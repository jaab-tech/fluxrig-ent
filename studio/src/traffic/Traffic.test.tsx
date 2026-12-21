import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { gap, hexRows, nanosBetween, pairs, roundTrip, span, trafficURL, TRAFFIC_FLUSH_MS, type TrafficRecord, type Tracked } from './data';
import { resetSpecCache, type SpecSemantics } from './spec';
import { SessionProvider } from '../session/SessionProvider';
import { TrafficSheet } from './Traffic';
import { handedOff } from './handoff';

class FakeES {
  static all: FakeES[] = [];
  listeners = new Map<string, Array<(e: MessageEvent<string>) => void>>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeES.all.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    act(() => this.listeners.get(type)?.forEach((fn) => fn({ data: JSON.stringify(data) } as MessageEvent<string>)));
  }
}

const scenario = `gears:
  - name: decode-request
    type: codec_iso8583
    deploy: rack-1
    config: {spec_path: "showcase:1.0.0"}
  - name: decode-reply
    type: codec_iso8583
    deploy: rack-1
    config: {spec_path: "showcase:1.0.0"}
  - name: router
    type: router
    deploy: rack-1
  - name: decode-elsewhere
    type: codec_iso8583
    deploy: rack-2
`;

const semantics: SpecSemantics = {
  id: 'iso8583-v87-ascii',
  version: '3.1.0',
  hash: 'e25306fd6284aaaa',
  correlate_on: ['stan', 'terminal_id'],
  messages: {
    '0200': {
      name: 'Financial Request',
      meaning: 'Request to authorize and post a financial transaction.',
      flow: 'request',
      pairs_with: '0210',
      transitions: ['0400'],
      fields: [
        { de: 2, name: 'Primary Account Number', usage: 'mandatory' },
        { de: 11, name: 'Systems Trace Audit Number', usage: 'mandatory' },
        { de: 52, name: 'Personal Identification Number Data', usage: 'mandatory', when: "field(22) == '01'" },
      ],
    },
    '0210': { name: 'Financial Response', flow: 'response', pairs_with: '0200' },
    '0400': { name: 'Reversal Request', flow: 'request' },
  },
  fields: {
    '2': { de: 2, name: 'Primary Account Number', alias: 'pan', sensitivity: 'pan', meaning: 'The card number.' },
    '3': {
      de: 3,
      name: 'Processing Code',
      parts_layout: 'positional',
      parts: [{ key: '1', name: 'Transaction type', values: { name: 'processing_txn_type', closed: true, values: [{ code: '00', name: 'Goods and services' }] } }],
    },
    '4': { de: 4, name: 'Amount, Transaction', meaning: 'The amount.', rules: [{ mtis: ['0200'], usage: 'mandatory' }] },
    '39': {
      de: 39,
      name: 'Response Code',
      values: { name: 'response_code', closed: true, values: [{ code: '00', name: 'Approved' }, { code: '05', name: 'Do not honor' }] },
    },
  },
};

beforeEach(() => {
  resetSpecCache();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  FakeES.all = [];
  vi.stubGlobal('EventSource', FakeES);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
    const path = new URL(req.url).pathname;
    if (path === '/api/v1/scenario/active') return Promise.resolve(new Response(scenario, { headers: { 'Content-Type': 'text/yaml' } }));
    if (path === '/api/v1/session') return Promise.resolve(Response.json({ active: true }));
    if (path === '/studio/api/traffic/spec/e25306fd6284') return Promise.resolve(Response.json(semantics));
    return Promise.resolve(new Response('not found', { status: 404 }));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Where() {
  const l = useLocation();
  return <output aria-label="address">{l.pathname + l.search}</output>;
}

function screenAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/traffic/:rack" element={<TrafficSheet />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

const request: TrafficRecord = {
  time: '2026-12-15T12:00:00Z',
  rack: 'rack-1',
  gear: 'decode-request',
  port: 'in',
  direction: 'out',
  msg_id: 'm-1',
  mti: '0200',
  mti_name: 'Financial Request',
  key: '000123|SHOW0001',
  flow: 'request',
  named: true,
  raw_withheld: true,
  fields: [
    { id: 2, value: '411111******1111', masked: true, name: 'Primary Account Number' },
    { id: 4, value: '000000050000', name: 'Amount, Transaction', meaning: 'The amount.' },
  ],
};

const reply: TrafficRecord = {
  time: '2026-12-15T12:00:00.004Z',
  rack: 'rack-1',
  gear: 'decode-reply',
  port: 'in',
  direction: 'out',
  msg_id: 'm-2',
  mti: '0210',
  mti_name: 'Financial Response',
  key: '000123|SHOW0001',
  flow: 'response',
  request_id: 'm-1',
  round_trip_us: 4200,
  named: true,
  raw_hex: '30323130',
  fields: [{ id: 39, value: '00', name: 'Response Code', value_name: 'Approved' }],
};

describe('the traffic helpers', () => {
  it('builds the address of the stream', () => {
    expect(trafficURL('rack-1', ['a.in', 'b.out'], false)).toBe('/studio/api/traffic/live?rack=rack-1&port=a.in&port=b.out');
    expect(trafficURL('rack-1', ['a.in'], true)).toBe('/studio/api/traffic/live?rack=rack-1&port=a.in&clear=true');
    expect(trafficURL('rack-1', ['a.in'], false, '2h')).toBe('/studio/api/traffic/live?rack=rack-1&port=a.in&keep=2h');
  });

  it('pairs a reply with its request by the message id the Rack names', () => {
    const recs: Tracked[] = [
      { seq: 0, rec: request },
      { seq: 1, rec: reply },
      { seq: 2, rec: { ...reply, msg_id: 'm-3', request_id: 'gone' } },
      { seq: 3, rec: { ...reply, msg_id: 'm-2b', direction: 'in' } },
    ];
    const p = pairs(recs);
    expect(p.requestOf.get('m-2')?.seq).toBe(0);
    expect(p.replyOf.get('m-1')?.map((t) => t.seq)).toEqual([1]);
    expect(p.requestOf.has('m-3')).toBe(false);
  });

  it('writes a round trip in the unit that reads best', () => {
    expect(roundTrip(undefined)).toBe('');
    expect(roundTrip(850)).toBe('850 µs');
    expect(roundTrip(4200)).toBe('4.20 ms');
    expect(roundTrip(125_000)).toBe('125.0 ms');
    expect(roundTrip(2_500_000)).toBe('2.50 s');
  });

  it('measures the time between two hops to the nanosecond', () => {
    // Two hops of one message on one Rack, 80,119 ns apart: Date.parse alone gives 0.
    expect(nanosBetween('2026-12-18T17:47:50.901660779Z', '2026-12-18T17:47:50.901740898Z')).toBe(80_119);
    expect(gap('2026-12-18T17:47:50.901660779Z', '2026-12-18T17:47:50.901740898Z')).toBe('+80 µs');
    expect(gap('2026-12-18T17:47:50.9Z', '2026-12-18T17:47:51.0123Z')).toBe('+112 ms');
    expect(gap('2026-12-18T17:47:59.999999999Z', '2026-12-18T17:48:00.000000400Z')).toBe('+401 ns');
    expect(gap('2026-12-18T14:47:50.5-03:00', '2026-12-18T17:47:50.5045Z')).toBe('+4.5 ms');
    expect(gap('2026-12-18T17:47:50Z', '2026-12-18T17:47:53Z')).toBe('+3.00 s');
    expect(gap('not a time', '2026-12-18T17:47:50Z')).toBe('');
    expect(span(1_500)).toBe('1.5 µs');
  });

  it('lays a frame out in rows of 16 bytes', () => {
    const rows = hexRows('30323030' + '00'.repeat(14));
    expect(rows).toHaveLength(2);
    expect(rows[0].offset).toBe('0000');
    expect(rows[0].text.startsWith('0200')).toBe(true);
    expect(rows[1].offset).toBe('0010');
  });
});

describe('the traffic sheet', () => {
  it('follows the ports of the address and offers every port of the gears of the Rack', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out');
    expect(FakeES.all).toHaveLength(1);
    expect(FakeES.all[0].url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.out');

    const ports = await screen.findByRole('group', { name: 'Ports to watch' });
    await within(ports).findByLabelText('decode-reply.out');
    expect(within(ports).getByLabelText('router.in')).toBeTruthy();
    expect(within(ports).queryByLabelText('decode-elsewhere.in')).toBeNull();

    await userEvent.click(within(ports).getByLabelText('decode-reply.out'));
    expect(screen.getByLabelText('address').textContent).toBe('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    expect(FakeES.all[0].closed).toBe(true);
    expect(FakeES.all.at(-1)!.url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.out&port=decode-reply.out');
  });

  it('sorts the messages by a column header, and turns the order round', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    es.emit('record', request);
    es.emit('record', reply);
    const table = await screen.findByRole('table', { name: 'Messages' });
    const port = within(table).getByRole('button', { name: /^Port/ });
    await userEvent.click(port);
    expect(port.closest('th')).toHaveAttribute('aria-sort', 'ascending');
    expect((screen.getByLabelText('Order') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Port, ascending');
    await userEvent.click(port);
    expect(port.closest('th')).toHaveAttribute('aria-sort', 'descending');
    await userEvent.selectOptions(screen.getByLabelText('Order'), 'newest');
    expect(within(table).getByRole('button', { name: /^Time/ }).closest('th')).toHaveAttribute('aria-sort', 'descending');
  });

  it('folds the ports and the filters, says what is on, and remembers it', async () => {
    localStorage.clear();
    const first = screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    const portsSummary = (await screen.findByText('Ports to watch', { selector: 'summary span' })).closest('summary')!;
    await userEvent.click(portsSummary);
    expect(portsSummary.closest('details')!.open).toBe(false);
    expect(portsSummary.textContent).toBe('Ports to watch 2 watched: decode-request.out, decode-reply.out');

    await userEvent.selectOptions(screen.getByLabelText('Messages to show'), 'in');
    const filtersSummary = screen.getByText('Filters', { selector: 'summary span' }).closest('summary')!;
    await userEvent.click(filtersSummary);
    expect(filtersSummary.closest('details')!.open).toBe(false);
    expect(filtersSummary.textContent).toBe('Filters received only');

    // A new visit finds both folded.
    first.unmount();
    screenAt('/traffic/rack-1?port=decode-request.out');
    const again = (await screen.findByText('Ports to watch', { selector: 'summary span' })).closest('details')!;
    expect(again.open).toBe(false);
    localStorage.clear();
  });

  it('watches every port of a gear an older link names', async () => {
    screenAt('/traffic/rack-1?gear=decode-request&clear=true');
    expect(FakeES.all).toHaveLength(0);
    await screen.findByRole('group', { name: 'Ports to watch' });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByLabelText('address').textContent).toBe('/traffic/rack-1?clear=true&port=decode-request.in&port=decode-request.out');
    expect(FakeES.all).toHaveLength(1);
    expect(FakeES.all[0].url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.in&port=decode-request.out&clear=true');
  });

  it('shows the messages, their named fields and the pair with its round trip', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    es.emit('record', request);
    es.emit('record', reply);
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));

    const table = screen.getByRole('table', { name: 'Messages' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1].textContent).toContain('0210 Financial Response');
    expect(rows[1].textContent).toContain('4.20 ms');
    expect(rows[2].textContent).toContain('0200 Financial Request');
    expect(rows[2].textContent).toContain('4.20 ms');

    await userEvent.click(within(rows[2]).getByRole('button', { name: '0200 Financial Request' }));
    const msg = screen.getByRole('article', { name: 'Message' });
    const fields = within(msg).getByRole('table', { name: 'Fields' });
    expect(within(fields).getByText('Primary Account Number')).toBeTruthy();
    expect(within(fields).getByText('masked')).toBeTruthy();
    expect(within(msg).getByText(/Withheld: the message carries a value the spec marks sensitive/)).toBeTruthy();

    await userEvent.click(within(msg).getByRole('button', { name: /0210 Financial Response after 4.20 ms/ }));
    const replyMsg = screen.getByRole('article', { name: 'Message' });
    expect(within(replyMsg).getByText('Approved')).toBeTruthy();
    expect(within(replyMsg).getByLabelText('Raw frame').textContent).toContain('30 32 31 30');
    // The raw frame is a section that starts closed, and its summary gives its size.
    const raw = within(replyMsg).getByLabelText('Raw frame').closest('details');
    expect(raw?.open).toBe(false);
    expect(raw?.querySelector('summary')?.textContent).toMatch(/^Raw frame\d+ bytes$/);
    // A chevron shows that it folds.
    expect(raw?.querySelector('summary svg[aria-hidden="true"]')).toBeTruthy();
  });

  it('opens a message on a page of its own, and hands it over with its pair', async () => {
    localStorage.clear();
    screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    es.emit('record', request);
    es.emit('record', reply);
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    await userEvent.click(screen.getByRole('button', { name: '0200 Financial Request' }));
    const link = within(screen.getByRole('article', { name: 'Message' })).getByRole('link', { name: 'Open in a new tab' });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('href')).toBe('/id/m-1');
    link.addEventListener('click', (e) => e.preventDefault());
    await userEvent.click(link);
    expect(handedOff('m-1')?.map((r) => r.msg_id)).toEqual(['m-1', 'm-2']);
  });

  it('expands a message as its own page shows it, keeps the list receiving, and puts it back', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    es.emit('record', request);
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    await userEvent.click(screen.getByRole('button', { name: '0200 Financial Request' }));
    const msg = screen.getByRole('article', { name: 'Message' });
    await userEvent.click(within(msg).getByRole('button', { name: 'Expand' }));
    // The list, the filters and the stream state are out of view; the message
    // is shown whole, as on its own page, which the toolbar still opens.
    expect(screen.queryByRole('table', { name: 'Messages' })).toBeNull();
    expect(screen.queryByRole('toolbar', { name: 'Filters' })).toBeNull();
    expect(screen.queryByRole('status', { name: 'Stream' })).toBeNull();
    const whole = screen.getByRole('article', { name: 'Message' });
    expect(within(whole).queryByRole('button', { name: 'Expand' })).toBeNull();
    expect(within(whole).queryByRole('link', { name: 'Open in a new tab' })).toBeNull();
    const bar = screen.getByRole('toolbar', { name: 'Expanded message' });
    expect(within(bar).getByRole('link', { name: 'Open in a new tab' }).getAttribute('href')).toBe('/id/m-1');
    es.emit('record', reply);
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    expect(within(bar).getByText(/2 messages/)).toBeTruthy();
    await userEvent.click(within(bar).getByRole('button', { name: 'Back to the list' }));
    // What arrived while the message was expanded is in the list.
    const list = screen.getByRole('table', { name: 'Messages' });
    expect(within(list).getByRole('button', { name: /0210 Financial Response/ })).toBeTruthy();
  });

  it('shows the latest stored messages as it opens, then loads the earlier ones before the oldest shown', async () => {
    const asked: string[] = [];
    const pages = [
      { records: [reply], more: true },
      { records: [request], more: false },
    ];
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
      const url = new URL(req.url);
      if (url.pathname === '/api/v1/taps/storage') return Promise.resolve(Response.json({ max_keep: '24h', ports: [] }));
      if (url.pathname === '/studio/api/traffic/stored') {
        asked.push(url.search);
        return Promise.resolve(Response.json(pages.shift()));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    });
    screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    // Before any live message, the latest stored one is there.
    const first = await screen.findByRole('table', { name: 'Messages' });
    expect(within(first).getAllByRole('row')).toHaveLength(2);
    expect(asked).toEqual(['?rack=rack-1&port=decode-request.out&port=decode-reply.out&limit=50']);
    // The same message arriving live as well shows once.
    es.emit('record', reply);
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    expect(within(screen.getByRole('table', { name: 'Messages' })).getAllByRole('row')).toHaveLength(2);

    await userEvent.click(await screen.findByRole('button', { name: 'Load earlier messages' }));
    expect(asked[1]).toBe('?rack=rack-1&port=decode-request.out&port=decode-reply.out&to=2026-12-15T12%3A00%3A00.004Z&limit=200');
    const rows = within(screen.getByRole('table', { name: 'Messages' })).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1].textContent).toContain('0210 Financial Response');
    expect(rows[1].textContent).toContain('4.20 ms');
    expect(rows[2].textContent).toContain('0200 Financial Request');
    expect(screen.getByRole('status', { name: 'Messages shown' }).textContent).toContain('1 received and 1 loaded from the store');
    expect(screen.getByRole('button', { name: 'No earlier messages stored' })).toBeDisabled();
  });

  it('offers no stored messages when the Mixer stores none', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('tap.store.enabled is off', { status: 501 })));
    screenAt('/traffic/rack-1?port=decode-request.out');
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull();
  });

  it('says which taps the Rack refused and what it dropped', async () => {
    screenAt('/traffic/rack-1?port=router.audit');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['router.audit'], refused: [{ gear: 'router', port: 'audit', status: 404, code: 'unknown_port', error: 'gear "router" has no port "audit"' }] });
    es.emit('record', { ...request, dropped: 7 });
    es.emit('dropped', { count: 3 });
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent);
    expect(alerts).toContain('router.audit: gear "router" has no port "audit"');
    expect(alerts.some((a) => a?.includes('did not copy 7 messages'))).toBe(true);
    expect(alerts.some((a) => a?.includes('did not send 3 messages'))).toBe(true);
  });

  it('holds the list still when live updates are off, and counts the messages that wait', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    es.emit('record', request);
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    const rows = () => within(screen.getByRole('table', { name: 'Messages' })).getAllByRole('row');
    const live = screen.getByRole('checkbox', { name: 'Live updates' });
    expect(live).toBeChecked();
    await userEvent.click(live);
    es.emit('record', reply);
    es.emit('record', { ...reply, msg_id: 'm-3' });
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    expect(rows()).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Show 2 new messages' }));
    expect(rows()).toHaveLength(4);
    expect(live).not.toBeChecked();
    expect(screen.queryByRole('button', { name: /new message/ })).toBeNull();
    es.emit('record', { ...reply, msg_id: 'm-4' });
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    expect(rows()).toHaveLength(4);
    await userEvent.click(live);
    expect(rows()).toHaveLength(5);
  });

  it('shows one side of each gear when asked, and keeps the pairs', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out&port=decode-reply.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out', 'decode-reply.out'], refused: [] });
    es.emit('record', { ...request, direction: 'in' });
    es.emit('record', { ...reply, direction: 'out' });
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    await userEvent.selectOptions(screen.getByLabelText('Messages to show'), 'out');
    const rows = within(screen.getByRole('table', { name: 'Messages' })).getAllByRole('row');
    expect(rows).toHaveLength(2);
    await userEvent.click(within(rows[1]).getByRole('button', { name: '0210 Financial Response' }));
    const msg = screen.getByRole('article', { name: 'Message' });
    expect(within(msg).getByRole('button', { name: '0200 Financial Request' })).toBeTruthy();
  });

  it('takes the browser\'s own open event, which has no data', () => {
    screenAt('/traffic/rack-1?port=decode-request.out');
    const es = FakeES.all[0];
    act(() => es.listeners.get('open')?.forEach((fn) => fn(new Event('open') as MessageEvent<string>)));
    expect(screen.getByRole('status', { name: 'Stream' }).textContent).toMatch(/^Following/);
  });

  it('shows what the spec says of a message: its relations, the usage and the allowed values of each field', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out'], refused: [] });
    es.emit('record', {
      ...request,
      spec_id: 'iso8583-v87-ascii',
      spec_version: '3.1.0',
      spec_hash: 'e25306fd6284',
      fields: [
        { id: 2, value: '411111******1111', masked: true, name: 'Primary Account Number', alias: 'pan' },
        { id: 3, value: '990000', name: 'Processing Code' },
        { id: 3, sub: '1', value: '99', name: 'Transaction type' },
        { id: 4, value: '000000050000', name: 'Amount, Transaction' },
      ],
    });
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    await userEvent.click(screen.getByRole('button', { name: '0200 Financial Request' }));
    const msg = screen.getByRole('article', { name: 'Message' });
    await within(msg).findByText('Request to authorize and post a financial transaction.');
    expect(within(msg).getByRole('link', { name: 'iso8583-v87-ascii 3.1.0' }).getAttribute('href')).toBe('/spec/decode-request');
    expect(within(msg).getByText('A request, paired with 0210 Financial Response')).toBeTruthy();
    expect(within(msg).getByText('0400 Reversal Request')).toBeTruthy();
    expect(within(msg).getByText('No 0210 Financial Response seen yet.')).toBeTruthy();
    expect(within(msg).getByRole('alert').textContent).toContain('DE 11 Systems Trace Audit Number');
    expect(within(msg).getByRole('alert').textContent).not.toContain('DE 52');
    expect(within(msg).getByText(/mandatory only on a condition: DE 52 Personal Identification Number Data \(when field\(22\) == '01'\)/)).toBeTruthy();

    const fields = within(msg).getByRole('table', { name: 'Fields' });
    const amount = within(fields).getByRole('row', { name: /Amount, Transaction/ });
    expect(amount.textContent).toContain('mandatory');
    const part = within(fields).getByRole('row', { name: /Transaction type/ });
    expect(part.textContent).toContain('not in the closed set');

    await userEvent.click(within(part).getByRole('button', { name: 'Transaction type' }));
    const about = within(msg).getByRole('region', { name: 'About Transaction type' });
    expect(within(about).getByText(/a closed set, any other value is invalid/)).toBeTruthy();
    expect(within(about).getByRole('table', { name: 'Allowed values' }).textContent).toContain('Goods and services');
  });

  it('says why a reader gets no messages from a clear tap', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['decode-request.out'], refused: [], opens_taps: false });
    expect(screen.queryByText(/A tap with clear values is open/)).toBeNull();
    es.emit('withheld', { reason: 'a clear tap is open on a port this session follows' });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(/A tap with clear values is open on a port you follow/)).toBeTruthy();
  });

  it('follows the open taps for a reader, with no clear toggle and no clear request', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ active: true, scope: 'read' })));
    render(
      <SessionProvider>
        <MemoryRouter initialEntries={['/traffic/rack-1?port=decode-request.out&clear=true']}>
          <Routes>
            <Route path="/traffic/:rack" element={<TrafficSheet />} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByLabelText('Clear values and every payload')).toBeNull();
    expect(FakeES.all.at(-1)!.url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.out');
    FakeES.all.at(-1)!.emit('open', { rack: 'rack-1', ports: ['decode-request.out'], refused: [], opens_taps: false });
    expect(screen.getByRole('status', { name: 'Stream' }).textContent).toMatch(/^Following the taps that are open\./);
  });

  it('watches ports of every Rack in one stream, and names each port with its Rack', async () => {
    const stub = fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
      if (new URL(req.url).pathname === '/api/v1/racks')
        return Promise.resolve(Response.json([{ name: 'rack-1', status: 'active' }, { name: 'rack-2', status: 'active' }]));
      return stub(input, init);
    });
    render(
      <MemoryRouter initialEntries={['/traffic?port=rack-1/decode-request.in&port=rack-2/decode-elsewhere.out']}>
        <Routes>
          <Route path="/traffic" element={<TrafficSheet />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Traffic on every Rack' })).toBeTruthy();
    // Each Rack lists its own gears, and a port names its Rack.
    const two = await screen.findByRole('group', { name: 'Rack rack-2' });
    expect(within(two).getByRole('checkbox', { name: 'rack-2/decode-elsewhere.out' })).toHaveProperty('checked', true);
    expect(within(two).queryByRole('group', { name: 'rack-2 decode-request' })).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Rack rack-1' })).getByRole('checkbox', { name: 'rack-1/decode-request.in' })).toHaveProperty('checked', true);
    // One stream follows both Racks.
    const es = FakeES.all.at(-1)!;
    expect(es.url).toBe(trafficURL('', ['rack-1/decode-request.in', 'rack-2/decode-elsewhere.out'], false));
    es.emit('open', { rack: '', ports: ['rack-1/decode-request.in', 'rack-2/decode-elsewhere.out'], refused: [] });
    es.emit('record', request);
    es.emit('record', { ...request, rack: 'rack-2', gear: 'decode-elsewhere', port: 'out', msg_id: 'm-9' });
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));
    const list = screen.getByRole('table', { name: 'Messages' });
    expect(within(list).getByText('rack-2/')).toBeTruthy();
    expect(within(list).getByText('rack-1/')).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Group by' }), 'rack');
    expect(screen.getByRole('rowgroup', { name: 'Rack rack-2' })).toBeTruthy();
  });

  it('opens the ports of one Rack on every Rack', () => {
    screenAt('/traffic/rack-1?port=decode-request.in');
    // The crumb leads to every Rack, with the same ports.
    expect(screen.getByRole('link', { name: 'Traffic' }).getAttribute('href')).toBe('/traffic?port=rack-1%2Fdecode-request.in');
    // One Rack names its ports without it, and offers no grouping by Rack.
    expect(FakeES.all.at(-1)!.url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.in');
    expect(within(screen.getByRole('combobox', { name: 'Group by' })).queryByRole('option', { name: 'Rack' })).toBeNull();
  });

  it('marks the ports with an open tap, and keeps a reader from waiting on the others', async () => {
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
      const path = new URL(req.url).pathname;
      if (path === '/api/v1/scenario/active') return Promise.resolve(new Response(scenario, { headers: { 'Content-Type': 'text/yaml' } }));
      if (path === '/api/v1/session') return Promise.resolve(Response.json({ active: true, scope: 'read' }));
      if (path === '/api/v1/racks/rack-1/taps') return Promise.resolve(Response.json({ rack: 'rack-1', taps: [{ gear: 'decode-reply', port: 'out', clear: true, expires: '2026-12-15T12:02:00Z' }] }));
      return Promise.resolve(new Response('not found', { status: 404 }));
    });
    render(
      <SessionProvider>
        <MemoryRouter initialEntries={['/traffic/rack-1?port=decode-request.out']}>
          <Routes>
            <Route path="/traffic/:rack" element={<TrafficSheet />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </SessionProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const chooser = await screen.findByRole('group', { name: 'Ports to watch' });
    const reply = within(chooser).getByRole('checkbox', { name: 'decode-reply.out' }).closest('label')!;
    expect(within(reply).getByText('TAP')).toBeTruthy();
    expect(within(chooser).getByRole('checkbox', { name: 'decode-reply.in' }).closest('label')!.textContent).not.toContain('TAP');
    expect(screen.getByRole('alert').textContent).toMatch(/^No viewer holds a tap open on decode-request.out, so no live message will arrive from it/);

    await userEvent.click(within(chooser).getByRole('checkbox', { name: 'decode-request.out' }));
    expect(screen.getByLabelText('address').textContent).toBe('/traffic/rack-1');
    expect(within(chooser).getByRole('checkbox', { name: 'decode-request.out' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Watch the ports marked TAP' }));
    expect(screen.getByLabelText('address').textContent).toBe('/traffic/rack-1?port=decode-reply.out');
  });

  it('shows the identity, the metadata and the payload of a message no spec names', async () => {
    screenAt('/traffic/rack-1?port=router.out');
    const es = FakeES.all[0];
    es.emit('open', { rack: 'rack-1', ports: ['router.out'], refused: [] });
    es.emit('record', {
      time: '2026-12-15T12:00:01Z',
      rack: 'rack-1',
      gear: 'router',
      port: 'out',
      direction: 'out',
      msg_id: '01JFXY00000000000000ABCDEF',
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      metadata: { 'conn.id': 'c-7', 'route.name': 'issuer' },
      data: { amount: 500 },
    });
    es.emit('record', {
      time: '2026-12-15T12:00:02Z',
      rack: 'rack-1',
      gear: 'router',
      port: 'out',
      direction: 'out',
      msg_id: '01JFXY00000000000000FEDCBA',
      payload_withheld: true,
    });
    await act(() => vi.advanceTimersByTimeAsync(TRAFFIC_FLUSH_MS));

    const rows = within(screen.getByRole('table', { name: 'Messages' })).getAllByRole('row');
    expect(rows[1].textContent).toContain('router.out');
    await userEvent.click(within(rows[2]).getByRole('button', { name: 'Message …00ABCDEF' }));
    let msg = screen.getByRole('article', { name: 'Message' });
    expect(within(msg).getByText('4bf92f3577b34da6a3ce929d0e0e4736')).toBeTruthy();
    const meta = within(msg).getByRole('table', { name: 'Metadata' });
    expect(within(meta).getByRole('row', { name: /conn.id/ }).textContent).toContain('c-7');
    expect(JSON.parse(within(msg).getByLabelText('Payload').textContent!)).toEqual({ amount: 500 });

    await userEvent.click(within(rows[1]).getByRole('button', { name: 'Message …00FEDCBA' }));
    msg = screen.getByRole('article', { name: 'Message' });
    expect(within(msg).queryByLabelText('Payload')).toBeNull();
    expect(within(msg).getByText(/has no spec for its messages, so the Rack cannot tell which bytes are sensitive/)).toBeTruthy();
  });

  it('asks for clear values when the toggle is on', async () => {
    screenAt('/traffic/rack-1?port=decode-request.out');
    await userEvent.click(screen.getByLabelText('Clear values and every payload'));
    expect(FakeES.all.at(-1)!.url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.out&clear=true');
  });

  it('asks the Mixer to keep the records, within its maximum', async () => {
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init);
      if (new URL(req.url).pathname === '/api/v1/taps/storage') return Promise.resolve(Response.json({ max_keep: '8h0m0s', max_rows: 1000, ports: [] }));
      return Promise.resolve(new Response('not found', { status: 404 }));
    });
    screenAt('/traffic/rack-1?port=decode-request.out');
    const keep = (await screen.findByLabelText(/Keep the records/)) as HTMLSelectElement;
    expect([...keep.options].map((o) => o.value)).toEqual(['', '15m', '1h', '8h']);
    await userEvent.selectOptions(keep, '1h');
    expect(screen.getByLabelText('address').textContent).toBe('/traffic/rack-1?port=decode-request.out&keep=1h');
    expect(FakeES.all.at(-1)!.url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.out&keep=1h');
  });

  it('offers no keep when the Mixer stores no records', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('tap.store.enabled is off', { status: 501 })));
    screenAt('/traffic/rack-1?port=decode-request.out&keep=1h');
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByLabelText(/Keep the records/)).toBeNull();
    expect(FakeES.all.at(-1)!.url).toBe('/studio/api/traffic/live?rack=rack-1&port=decode-request.out');
  });
});

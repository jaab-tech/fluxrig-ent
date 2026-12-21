import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LogLines, LogsPage, LogsProvider, type LogLine } from './Logs';
import { LogTail, TAIL_FLUSH_MS, TAIL_KEEP } from './Tail';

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

function mixer() {
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    switch (url.pathname) {
      case '/api/v1/health':
        return Response.json({ status: 'ok', entity_id: 'mixer-id' });
      case '/api/v1/racks':
        return Response.json([{ name: 'rack-a', status: 'active', online: true }]);
      case '/api/v1/entities/stats':
        return Response.json([{ entity_id: 'mixer-id', entity_name: 'mixer-1', metrics: {} }]);
      case '/api/v1/topology/status':
        return Response.json({});
      case '/api/v1/telemetry/logs/stats':
        return Response.json({
          since: '2026-12-15T09:00:00Z',
          total: 600,
          by_severity: { INFO: 600 },
          entities: [{ entity_name: 'rack-a', total: 600, by_severity: { INFO: 600 } }],
        });
      case '/api/v1/telemetry/logs':
        return Response.json([]);
      case '/api/v1/session':
        return Response.json({ active: true });
    }
    return new Response('not found', { status: 404 });
  };
  return { respond };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  FakeES.all = [];
  vi.stubGlobal('EventSource', FakeES);
  const server = mixer();
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    server.respond(input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init)),
  );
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
        <Route
          path="/logs/*"
          element={
            <LogsProvider>
              <Routes>
                <Route index element={<LogsPage />} />
                <Route path="lines" element={<LogLines />} />
                <Route path="live" element={<LogTail />} />
              </Routes>
            </LogsProvider>
          }
        />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });

const line = (body: string, over: Partial<LogLine> = {}): LogLine => ({
  timestamp: '2026-12-15T10:00:00Z',
  entity_name: 'rack-a',
  severity: 'INFO',
  body,
  attributes: { stan: '000123' },
  ...over,
});

// lines sends lines on the stream and lets the page add them.
function send(es: FakeES, ...bodies: string[]) {
  for (const b of bodies) es.emit('line', line(b));
  act(() => vi.advanceTimersByTime(TAIL_FLUSH_MS));
}

function shownBodies(): string[] {
  const list = screen.queryByLabelText('Log lines');
  if (!list) return [];
  return within(list)
    .getAllByRole('listitem')
    .map((li) => li.querySelector('summary span:last-child')?.textContent ?? '');
}

function stream(): FakeES {
  const es = FakeES.all.at(-1);
  if (!es) throw new Error('no stream was opened');
  return es;
}

describe('the live tail', () => {
  it('opens the stream with the filters of the address and shows the lines as they arrive', async () => {
    screenAt('/logs/live?entity=rack-a');
    expect(await screen.findByRole('heading', { name: 'Live logs of rack-a' })).toBeInTheDocument();
    expect(stream().url).toBe('/studio/api/logs/live?entity=rack-a');
    expect(screen.getByLabelText('Stream').textContent).toBe('Connecting to the Mixer.');
    stream().emit('open', {});
    expect(screen.getByLabelText('Stream').textContent).toBe('Following the lines as they arrive, every level.');
    expect(screen.getByText('No line arrived yet.')).toBeInTheDocument();

    send(stream(), 'first', 'second');
    expect(shownBodies()).toEqual(['first', 'second']);
    expect(screen.getByLabelText('Lines shown').textContent).toContain('2 lines shown, 2 received.');
  });

  it('keeps the levels and the sources chosen, from one stream of every source', async () => {
    screenAt('/logs/live?entity=rack-a&entity=issuer&level=WARN&level=ERROR');
    expect(await screen.findByRole('heading', { name: 'Live logs of 2 sources' })).toBeInTheDocument();
    expect(stream().url).toBe('/studio/api/logs/live');
    stream().emit('open', {});
    expect(screen.getByLabelText('Stream').textContent).toBe('Following the lines as they arrive, WARN, ERROR.');
    for (const l of [
      line('kept warning', { severity: 'WARNING' }),
      line('dropped info'),
      line('kept error', { entity_name: 'issuer', severity: 'ERROR' }),
      line('other source', { entity_name: 'mixer-1', severity: 'ERROR' }),
    ])
      stream().emit('line', l);
    act(() => vi.advanceTimersByTime(TAIL_FLUSH_MS));
    expect(shownBodies()).toEqual(['kept warning', 'kept error']);
  });

  it('holds the lines while paused and shows them on resume', async () => {
    screenAt('/logs/live');
    await screen.findByRole('heading', { name: 'Live logs of every entity' });
    const u = user();
    send(stream(), 'before');
    await u.click(screen.getByRole('button', { name: 'Pause' }));
    send(stream(), 'during 1', 'during 2');
    expect(shownBodies()).toEqual(['before']);
    expect(screen.getByRole('alert').textContent).toBe('Paused. 2 new lines arrived since. Resume to show them.');
    await u.click(screen.getByRole('button', { name: 'Resume' }));
    expect(shownBodies()).toEqual(['before', 'during 1', 'during 2']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the newest lines only', async () => {
    screenAt('/logs/live');
    await screen.findByRole('heading', { name: 'Live logs of every entity' });
    send(stream(), ...Array.from({ length: TAIL_KEEP + 5 }, (_, i) => `line ${i}`));
    const bodies = shownBodies();
    expect(bodies).toHaveLength(TAIL_KEEP);
    expect(bodies[0]).toBe('line 5');
    expect(screen.getByLabelText('Lines shown').textContent).toContain('1,000 lines shown, 1,005 received.');
  });

  it('says how many lines the Mixer did not send', async () => {
    screenAt('/logs/live');
    await screen.findByRole('heading', { name: 'Live logs of every entity' });
    stream().emit('dropped', { count: 40 });
    stream().emit('dropped', { count: 2 });
    expect(screen.getByRole('alert').textContent).toBe('This browser fell behind, and the Mixer did not send 42 lines.');
  });

  it('clears and searches the lines', async () => {
    screenAt('/logs/live');
    await screen.findByRole('heading', { name: 'Live logs of every entity' });
    const u = user();
    send(stream(), 'old one');
    await u.click(screen.getByRole('button', { name: 'Clear' }));
    expect(shownBodies()).toEqual([]);
    send(stream(), 'issuer declined', 'issuer approved');
    await u.type(screen.getByLabelText('Search the lines'), 'declined');
    expect(shownBodies()).toEqual(['issuer declined']);
    expect(screen.getByLabelText('Lines shown').textContent).toContain('1 hold "declined"');
  });

  it('opens a new stream when the filters change, and closes the old one', async () => {
    screenAt('/logs/live');
    await user().click(await screen.findByText('Sources: Every source'));
    const first = stream();
    await user().click(await screen.findByLabelText('Read rack-a with the other sources ticked'));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/live?entity=rack-a');
    expect(first.closed).toBe(true);
    expect(stream().url).toBe('/studio/api/logs/live?entity=rack-a');
  });

  it('is reached from the stored lines with their filters', async () => {
    screenAt('/logs/lines?since=3h&entity=rack-a&level=ERROR');
    await screen.findByRole('link', { name: 'Follow live' });
    await user().click(screen.getByRole('link', { name: 'Follow live' }));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/live?since=3h&entity=rack-a&level=ERROR');
    expect(stream().url).toBe('/studio/api/logs/live?entity=rack-a');
    await user().click(screen.getByRole('link', { name: 'Read the stored lines' }));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?since=3h&entity=rack-a&level=ERROR');
    expect(stream().closed).toBe(true);
  });
});

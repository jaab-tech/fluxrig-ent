import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';
import { LiveRunsProvider } from './live';
import { LiveRunSheet, RunsPage, RunsProvider, StartRunSheet } from './Runs';
import { FIRST_REPORT_WAIT_MS } from './StartRun';
import type { LiveRun, Run } from './types';

// jsdom has no canvas: the chart is checked in the browser tests.
vi.mock('../components/Chart', () => ({ Chart: ({ label }: { label: string }) => <div data-testid="chart" aria-label={label} /> }));

type Call = { method: string; path: string; headers: Headers; body: string };

// A stand-in for the stream, driven by the test.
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

const run = (over: Partial<Run>): Run => ({
  id: 1, run_id: 'r', rack: 'rack-a', subject: 's', state: 'closed', started_at: '2026-12-09T12:00:00Z', closed_at: '2026-12-09T12:00:10Z',
  test_case: 'smoke', scenario_urn: 'switch:v1.0.0', verdict: 'pass', sent: 300, matched: 300, sent_tps: 50, round_trip_p50_ms: 2, round_trip_p90_ms: 3, round_trip_p99_ms: 7, ...over,
});

const live = (over: Partial<LiveRun>): LiveRun => ({
  controller: 'driver', run_id: 'smoke-1', state: 'running', started_at: 1, updated_at: 2, elapsed_sec: 3, sent: 150, observed: 149, matched: 148, unmatched: 0, expired: 1,
  in_flight: 2, answered: 149, errors: 0, sent_tps: 50, matched_tps: 49, p50_ms: 2.5, p90_ms: 3, p99_ms: 7, latency_source: 'round_trip',
  gears: [{ gear: 'src', role: 'source', rack: 'rack-a', final: false }, { gear: 'watch', role: 'observer', rack: 'rack-a', final: false }],
  history: [{ at: 1000, sent_tps: 49 }, { at: 2000, sent_tps: 50 }], ...over,
});

const SCENARIO_YAML = `gears:
  - name: driver
    type: sim_load
    config:
      run_id: configured
      active_test_case: smoke
      test_cases:
        smoke: { rate_tps: 50 }
        soak: { rate_tps: 200 }
  - name: scheme
    type: sim_source
`;

function mixer() {
  const calls: Call[] = [];
  const state = {
    runs: [run({ id: 3, run_id: 'older', verdict: 'fail', started_at: '2026-12-09T11:00:00Z' }), run({ id: 9, run_id: 'newer', started_at: '2026-12-09T13:00:00Z' }), run({ id: 12, run_id: 'going', state: 'open', verdict: undefined })],
    trail: 200,
    trailMessage: '',
    startStatus: 200,
    startError: '',
    yaml: SCENARIO_YAML,
  };
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const body = await request.text();
    calls.push({ method: request.method, path: url.pathname, headers: request.headers, body });
    if (url.pathname === '/studio/api/runs') {
      return state.trail === 200 ? Response.json(state.runs) : new Response(state.trailMessage, { status: state.trail });
    }
    if (url.pathname === '/api/v1/scenarios') return Response.json([{ name: 'switch', tag: 'v1.0.0', urn: 'switch:v1.0.0', hash: 'a', active: true }]);
    if (url.pathname === '/api/v1/scenario/active') return new Response(state.yaml, { headers: { 'Content-Type': 'application/x-yaml' } });
    if (url.pathname.startsWith('/api/v1/control/sim/')) {
      return state.startStatus === 200 ? Response.json({ status: 'ok' }) : new Response(state.startError, { status: state.startStatus });
    }
    if (url.pathname === '/api/v1/session') return Response.json({ active: true });
    return new Response('not found', { status: 404 });
  };
  return { calls, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  FakeES.all = [];
  vi.stubGlobal('EventSource', FakeES);
  server = mixer();
  // Studio's own routes are read with a relative address; the typed client sends a Request.
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    server.respond(input instanceof Request ? input : new Request(new URL(String(input), window.location.origin), init)),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LIVE = '/runs/live/driver/smoke-1';

// The pages of the runs section, as the shell puts them.
function open(path = '/runs') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <LiveRunsProvider>
          <RunsProvider>
            <Routes>
              <Route path="/runs" element={<RunsPage />} />
              <Route path="/runs/new" element={<StartRunSheet />} />
              <Route path="/runs/live/:controller/:run" element={<LiveRunSheet />} />
              <Route
                path="/runs/:id"
                element={
                  <>
                    <p>detail of a run</p>
                    <Link to="/runs">back to the runs</Link>
                  </>
                }
              />
              <Route path="/scenarios" element={<p>the scenarios</p>} />
            </Routes>
          </RunsProvider>
        </LiveRunsProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

const es = () => FakeES.all[FakeES.all.length - 1];
const TRAIL = { name: 'Runs in the trail' };
const history = () => within(screen.getByRole('table', TRAIL));
const trailRows = () => history().getAllByRole('row').slice(1);
// The live tail of the runs opens with the page.
const following = () => waitFor(() => expect(FakeES.all.length).toBeGreaterThan(0));
const startBody = () => JSON.parse(server.calls.find((c) => c.path === '/api/v1/control/sim/start')!.body) as Record<string, string>;

describe('past runs', () => {
  it('lists the runs of the trail with their verdict, newest first, and opens only those that closed', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('table', TRAIL);
    const rows = trailRows();
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => within(r).getByRole('button').textContent)).toEqual(['newer', 'going', 'older']);
    expect(within(rows[0]).getByText('Passed')).toBeTruthy();
    expect(within(rows[1]).getByText('Open')).toBeTruthy();
    expect(within(rows[2]).getByText('Failed')).toBeTruthy();
    expect(screen.getByText('3 runs')).toBeTruthy();
    const details = () => within(screen.getByRole('complementary', { name: 'Details' }));
    await user.click(within(rows[0]).getByRole('button', { name: 'Show newer' }));
    expect(details().getByRole('link', { name: 'Open the result' }).getAttribute('href')).toBe('/runs/9');
    await user.click(within(rows[1]).getByRole('button', { name: 'Show going' }));
    expect(details().queryByRole('link', { name: 'Open the result' })).toBeNull();
    expect(details().getByText(/still open in the trail/)).toBeTruthy();
  });

  it('filters by verdict and by text, and says when nothing matches', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('table', TRAIL);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Verdict' }), 'fail');
    expect(trailRows()).toHaveLength(1);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Verdict' }), 'open');
    expect(history().getByText('going')).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Verdict' }), '');
    await user.type(screen.getByRole('searchbox', { name: 'Search the runs' }), 'nothing like it');
    expect(screen.getByText('No run matches.')).toBeTruthy();
  });

  it('says what the trail says when it cannot give the runs', async () => {
    for (const [status, message, text] of [
      [501, 'the audit trail is off', /audit trail is off on this Mixer/],
      [409, 'seal 3 does not verify', /seal 3 does not verify/],
      [503, 'the store does not answer', /the store does not answer/],
    ] as const) {
      server.state.trail = status;
      server.state.trailMessage = message;
      const view = open();
      expect(await screen.findByText(text)).toBeTruthy();
      expect(screen.queryByRole('table', TRAIL)).toBeNull();
      view.unmount();
    }
  });

  it('reads the trail when asked, and not on a timer', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('table', TRAIL);
    const reads = () => server.calls.filter((c) => c.path === '/studio/api/runs').length;
    expect(reads()).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(reads()).toBe(2));
  });
});

describe('starting a run', () => {
  it('offers the test cases of a sim_load gear of the active scenario and starts the one chosen', async () => {
    const user = userEvent.setup();
    open('/runs/new');
    const panel = await screen.findByRole('region', { name: 'Start a run' });
    const cases = within(panel).getByRole('combobox', { name: 'Test case' }) as HTMLSelectElement;
    expect(Array.from(cases.options).map((o) => o.value)).toEqual(['smoke', 'soak']);
    expect(cases.value, 'the default one is chosen').toBe('smoke');
    expect(within(panel).getByText(/against switch:v1.0.0/)).toBeTruthy();

    await user.selectOptions(cases, 'soak');
    const id = (within(panel).getByRole('textbox', { name: 'Run id' }) as HTMLInputElement).value;
    expect(id).toMatch(/^soak-\d{8}-\d{6}$/);
    await user.click(within(panel).getByRole('button', { name: 'Start the run' }));
    await waitFor(() => expect(server.calls.some((c) => c.path === '/api/v1/control/sim/start')).toBe(true));
    expect(startBody()).toEqual({ gear: 'driver', run_id: id, test_case: 'soak' });
    expect(server.calls.find((c) => c.path === '/api/v1/control/sim/start')?.headers.get('X-Fluxrig-Console')).toBe('1');
    expect(await within(panel).findByText(`Started ${id}. Waiting for its first report.`)).toBeTruthy();
  });

  it('refuses a run id that is not one token, and says why the Mixer refused a start', async () => {
    const user = userEvent.setup();
    open('/runs/new');
    const panel = await screen.findByRole('region', { name: 'Start a run' });
    const id = within(panel).getByRole('textbox', { name: 'Run id' });
    await user.clear(id);
    await user.type(id, 'a.b');
    expect(within(panel).getByRole('button', { name: 'Start the run' }).hasAttribute('disabled')).toBe(true);
    expect(within(panel).getByText(/A run id has letters, digits/)).toBeTruthy();

    await user.clear(id);
    await user.type(id, 'mine-1');
    server.state.startStatus = 503;
    server.state.startError = 'no gear acknowledged the command';
    await user.click(within(panel).getByRole('button', { name: 'Start the run' }));
    expect((await within(panel).findByRole('alert')).textContent).toContain('no gear acknowledged the command');
  });

  it('says so when no report of the run arrives, and stops saying so when one does', async () => {
    const user = userEvent.setup();
    open('/runs/new');
    const panel = await screen.findByRole('region', { name: 'Start a run' });
    await user.type(within(panel).getByRole('textbox', { name: 'Run id' }), '-x');
    const id = (within(panel).getByRole('textbox', { name: 'Run id' }) as HTMLInputElement).value;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => {
      within(panel).getByRole('button', { name: 'Start the run' }).click();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(within(panel).getByText(/Waiting for its first report/)).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIRST_REPORT_WAIT_MS + 100);
    });
    expect(within(panel).getByRole('alert').textContent).toContain(`No report of ${id} arrived`);

    // A report of that run arrives: the warning goes, and the run opens.
    es().emit('run', live({ run_id: id }));
    expect(screen.queryByRole('region', { name: 'Start a run' })).toBeNull();
    expect(screen.getByRole('article', { name: `Run ${id}` })).toBeTruthy();
  });

  it('says so when the active scenario has no load gear', async () => {
    server.state.yaml = 'gears:\n  - name: scheme\n    type: sim_source\n';
    const page = open('/runs/new');
    // The page of a start says why, and leads to the scenarios.
    expect(await screen.findByText(/has no/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Start a run' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Scenarios' }).getAttribute('href')).toBe('/scenarios');
    page.unmount();
    // The Runs page says it too, and offers no start.
    open('/runs');
    expect(await screen.findByText(/has no sim_load gear/)).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Start a run' });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(start.getAttribute('title')).toBe('The active scenario has no sim_load gear, so there is no run to start.');
  });
});

describe('runs going on', () => {
  it('lists a run from its snapshot on the Runs page and opens its card on a page of its own', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('region', { name: 'Runs going on' });
    expect(screen.getByText(/No run is reporting/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Start a run' }).getAttribute('href')).toBe('/runs/new');
    es().emit('snapshot', [live({})]);
    const line = await screen.findByRole('link', { name: 'Run smoke-1' });
    expect(line.getAttribute('href')).toBe(LIVE);
    expect(line.textContent).toContain('150 sent');
    await user.click(line);
    expect(await screen.findByRole('article', { name: 'Run smoke-1' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Runs' }).getAttribute('href')).toBe('/runs');
  });

  it('shows a run from its snapshot, updates it in place, and says what each gear reported', async () => {
    open(LIVE);
    await following();
    es().emit('snapshot', [live({})]);
    const card = await screen.findByRole('article', { name: 'Run smoke-1' });
    expect(within(card).getByText('Running')).toBeTruthy();
    expect(within(card).getByText('150')).toBeTruthy();
    expect(within(card).getByText('Sending 50.0/s, matching 49.0/s.')).toBeTruthy();
    expect(within(card).getByTestId('chart')).toBeTruthy();
    expect(within(within(card).getByRole('table', { name: 'Gears of smoke-1' })).getAllByText('so far')).toHaveLength(2);

    es().emit('run', live({ sent: 400, state: 'stopping' }));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(within(screen.getByRole('article')).getByText('400')).toBeTruthy();
    expect(within(screen.getByRole('article')).getByText('Stopping')).toBeTruthy();
  });

  it('says so when the run of the address does not report', async () => {
    open(LIVE);
    act(() => es().onopen?.());
    expect(await screen.findByText(/does not report any more/)).toBeTruthy();
  });

  it('stops a run that is going on, through its controller', async () => {
    const user = userEvent.setup();
    open(LIVE);
    await following();
    es().emit('snapshot', [live({})]);
    await user.click(await screen.findByRole('button', { name: 'Stop the run' }));
    await waitFor(() => expect(server.calls.some((c) => c.path === '/api/v1/control/sim/stop')).toBe(true));
    expect(JSON.parse(server.calls.find((c) => c.path === '/api/v1/control/sim/stop')!.body)).toEqual({ gear: 'driver' });
  });

  it('offers no stop for a run that ended, and looks for its result in the trail', async () => {
    const user = userEvent.setup();
    server.state.runs = [];
    open(LIVE);
    await following();
    es().emit('snapshot', [live({ state: 'ended' })]);
    const card = await screen.findByRole('article', { name: 'Run smoke-1' });
    expect(within(card).queryByRole('button', { name: 'Stop the run' })).toBeNull();
    expect(within(card).queryByText(/Sending/)).toBeNull();
    // The Mixer seals the result after the card is on the screen.
    server.state.runs = [run({ id: 21, run_id: 'smoke-1' })];
    await user.click(within(card).getByRole('button', { name: 'Look for the result' }));
    expect(await screen.findByText('detail of a run')).toBeTruthy();
    // The search ended when it opened the result: leaving the result stays left.
    await user.click(screen.getByRole('link', { name: 'back to the runs' }));
    await screen.findByRole('table', TRAIL);
    expect(screen.queryByText('detail of a run')).toBeNull();
  });

  it('puts away a run that ended, by hand and when it is in the trail', async () => {
    const user = userEvent.setup();
    server.state.runs = [run({ id: 30, run_id: 'sealed', closed_at: '2026-12-09T12:00:10Z' })];
    open();
    await screen.findByRole('table', TRAIL);
    es().emit('snapshot', [
      live({ run_id: 'sealed', state: 'ended', started_at: Date.parse('2026-12-09T12:00:00Z') }),
      live({ run_id: 'unsealed', state: 'ended', started_at: Date.parse('2026-12-09T12:00:00Z') }),
      live({ run_id: 'reused', state: 'ended', started_at: Date.parse('2026-12-09T13:00:00Z') }),
    ]);
    // 'sealed' is in the trail already; 'unsealed' is not; a run id used again is not the closed one.
    await screen.findByRole('link', { name: 'Run unsealed' });
    expect(screen.queryByRole('link', { name: 'Run sealed' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Run reused' })).toBeTruthy();
    await user.click(screen.getByRole('link', { name: 'Run unsealed' }));
    // Put away on its page, the run leaves the list it goes back to.
    await user.click(within(await screen.findByRole('article', { name: 'Run unsealed' })).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('article', { name: 'Run unsealed' })).toBeNull();
    await screen.findByRole('link', { name: 'Run reused' });
    expect(screen.queryByRole('link', { name: 'Run unsealed' })).toBeNull();
  });

  it('says when the result is not sealed yet', async () => {
    const user = userEvent.setup();
    server.state.runs = [];
    open(LIVE);
    await following();
    es().emit('snapshot', [live({ state: 'ended' })]);
    await user.click(await screen.findByRole('button', { name: 'Look for the result' }));
    expect((await screen.findByText(/is not in the trail yet/)).textContent).toContain('smoke-1');
  });

  it('shows a run that stalled, whether it follows, and what it missed', async () => {
    open(LIVE);
    await following();
    act(() => es().onopen?.());
    expect(screen.getByText('Following')).toBeTruthy();
    es().emit('snapshot', [live({ state: 'stalled' })]);
    expect((await screen.findByRole('article')).textContent).toContain('Stalled: no report for a while');
    es().emit('dropped', { count: 7 });
    expect(screen.getByText(/missed 7 updates/)).toBeTruthy();
    act(() => es().onerror?.());
    expect(screen.getByText('Reconnecting')).toBeTruthy();
  });
});

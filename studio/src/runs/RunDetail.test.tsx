import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';
import { RunDetail } from './RunDetail';
import type { RunDetail as Detail } from './types';

// jsdom has no canvas: the chart is checked in the browser tests. The mock keeps
// what it was given, so a test can check the numbers behind the bars.
vi.mock('../components/Chart', () => ({
  Chart: ({ label, x, y, labels }: { label: string; x: number[]; y: number[]; labels?: string[] }) => (
    <div data-testid="chart" aria-label={label} data-x={x.join(',')} data-y={y.join(',')} data-labels={labels?.join(',')} />
  ),
}));

const detail = (over: Partial<Detail> = {}): Detail => ({
  id: 4, run_id: 'smoke-1', rack: 'rack-a', subject: 'flux.record.test.rack-a.smoke-1', state: 'closed',
  started_at: '2026-12-09T12:00:00Z', closed_at: '2026-12-09T12:00:10Z', test_case: 'smoke',
  scenario_urn: 'simulation_load_run:v1.0.0', scenario_hash: '3285f5aa3c86e0d1', verdict: 'pass', status: 'complete',
  sent: 300, matched: 300, sent_tps: 50.01, round_trip_p50_ms: 6.144, round_trip_p90_ms: 7, round_trip_p99_ms: 7.168,
  duration: '6s', window_sec: 6.0, targets: 3, received: 300, answered: 300, observed: 300, unmatched: 0, expired: 0, in_flight: 0, duplicates: 0, dropped: 0, errors: 0,
  codes: { '00': 300 },
  criteria: [
    { name: 'max_p99_ms', threshold: 50, measured: 7.168, result: 'pass' },
    { name: 'allowed_codes', threshold: ['00'], measured: { '00': 300 }, result: 'pass' },
    { name: 'min_tps_ratio', threshold: 0.9, result: 'not_measurable', note: 'no window was reported' },
  ],
  round_trip: [{ up_to_ms: 0.5, count: 2 }, { up_to_ms: 6.5, count: 250 }, { up_to_ms: 120, count: 48 }],
  service: [{ up_to_ms: 1.2, count: 300 }],
  reports: [
    { gear: 'scheme', role: 'source', sent: 300 },
    { gear: 'watch', role: 'observer', received: 300, matched: 300 },
    { gear: 'issuer', role: 'responder', received: 300, answered: 300 },
  ],
  ...over,
});

let answer: { status: number; body: unknown };

beforeEach(() => {
  answer = { status: 200, body: detail() };
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    expect(String(input)).toBe('/studio/api/runs/4');
    return Promise.resolve(typeof answer.body === 'string' ? new Response(answer.body, { status: answer.status }) : Response.json(answer.body, { status: answer.status }));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const open = () =>
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/runs/4']}>
        <Routes>
          <Route path="/runs/:id" element={<RunDetail />} />
          <Route path="/runs" element={<p>all the runs</p>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );

describe('RunDetail', () => {
  it('names the run, its verdict, and what it was run against', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'smoke-1' })).toBeTruthy();
    expect(screen.getByText('Passed')).toBeTruthy();
    const what = screen.getByRole('region', { name: 'What was run' });
    expect(within(what).getByText('smoke')).toBeTruthy();
    expect(within(what).getByRole('link', { name: 'simulation_load_run:v1.0.0' }).getAttribute('href')).toBe('/scenarios/simulation_load_run?v=v1.0.0');
    expect(within(what).getByText('3285f5aa3c86e0d1')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Runs' }).getAttribute('href')).toBe('/runs');
  });

  it('shows each criterion with its threshold, what was measured and the result, and why one could not be', async () => {
    open();
    const table = await screen.findByRole('table', { name: 'Criteria' });
    const row = (name: string) => within(table).getByText(name).closest('tr')!;
    expect(within(row('max_p99_ms')).getByText('50')).toBeTruthy();
    expect(within(row('max_p99_ms')).getByText('7.168')).toBeTruthy();
    expect(within(row('max_p99_ms')).getByText('Met')).toBeTruthy();
    expect(within(row('allowed_codes')).getByText('["00"]')).toBeTruthy();
    expect(within(row('allowed_codes')).getByText('{"00":300}')).toBeTruthy();
    expect(within(row('min_tps_ratio')).getByText('Not measurable')).toBeTruthy();
    expect(within(row('min_tps_ratio')).getByText('no window was reported')).toBeTruthy();
  });

  it('says that a failed run failed, and that a run without criteria passed nothing', async () => {
    answer.body = detail({ verdict: 'fail', criteria: [{ name: 'max_error_rate', threshold: 0.01, measured: 0.2, result: 'fail' }] });
    const first = open();
    expect(await screen.findByText('Failed')).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'Criteria' })).getByText('Not met')).toBeTruthy();
    first.unmount();

    answer.body = detail({ verdict: 'not_evaluated', criteria: [] });
    open();
    expect(await screen.findByText('Not evaluated')).toBeTruthy();
    expect(screen.getByText('The test case has no criteria, so no run passes it.')).toBeTruthy();
  });

  it('shows the numbers, the codes and the reports of each target', async () => {
    open();
    const numbers = await screen.findByRole('region', { name: 'Numbers' });
    expect(within(numbers).getByText('50.0/s')).toBeTruthy();
    expect(within(numbers).getByText('6.0 s')).toBeTruthy();
    expect(within(numbers).getByText('6.14 ms')).toBeTruthy();
    expect(numbers.textContent).toContain('00: 300');
    const targets = within(screen.getByRole('table', { name: 'Reports of the targets' }));
    expect(targets.getAllByRole('row')).toHaveLength(4);
    expect(targets.getByText('issuer')).toBeTruthy();
  });

  it('draws the round trips and the service times from the buckets', async () => {
    open();
    await screen.findByRole('heading', { name: 'smoke-1' });
    const [round, service] = screen.getAllByTestId('chart');
    expect(round.getAttribute('aria-label')).toBe('Round trips');
    expect(service.getAttribute('aria-label')).toBe('Service times');
    expect(round.getAttribute('data-y')).toBe('2,250,48');
    expect(round.getAttribute('data-x')).toBe('0,1,2');
    expect(round.getAttribute('data-labels')).toBe('0.50,6.5,120');
    expect(service.getAttribute('data-y')).toBe('300');
    expect(screen.getAllByText(/at most 25% above the true value/)).toHaveLength(2);
  });

  it('says what a run that is incomplete is missing', async () => {
    answer.body = detail({ verdict: 'inconclusive', status: 'incomplete', missing: ['issuer'], service: [] });
    open();
    expect((await screen.findByRole('alert')).textContent).toContain('issuer');
    expect(screen.getByText('incomplete')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Service times' })).toBeNull();
  });

  it('says that a run with no scenario recorded did not say which', async () => {
    answer.body = detail({ scenario_urn: undefined, scenario_hash: undefined });
    open();
    expect(await screen.findByText('The run did not say which scenario it ran against.')).toBeTruthy();
  });

  it('says what it can of a run that has no closing event, of one that is gone, and of a trail that is off', async () => {
    answer.body = detail({ state: 'open', verdict: undefined });
    const a = open();
    expect(await screen.findByText(/has no closing event in the trail/)).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Criteria' })).toBeNull();
    a.unmount();

    answer = { status: 404, body: 'no run with this number' };
    const b = open();
    expect(await screen.findByText(/No run with this number is in the trail/)).toBeTruthy();
    b.unmount();

    answer = { status: 501, body: 'the audit trail is off' };
    open();
    expect(await screen.findByText('The audit trail is off on this Mixer.')).toBeTruthy();
  });
});

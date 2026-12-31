import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ControlsPage, resultOf } from './Controls';

const control = (id: string, responsibility: string) => ({
  description: `${id}.`,
  requirements: [
    {
      'requirement-url': 'https://fluxrig.org/schemas/calm/ccc-control.json',
      config: { 'control-id': id, name: `Name of ${id}`, description: `What it does for ${id}`, url: `https://ccc.finos.org/${id}`, responsibility },
    },
  ],
});

const CONTROLS = {
  'ccc-core-cn09': control('CCC.Core.CN09', 'fluxrig'),
  'ccc-core-cn11': control('CCC.Core.CN11', 'operator'),
  'ccc-logging-cn08': control('CCC.Logging.CN08', 'fluxrig'),
};

const evaluation = (key: string, data: object) => ({ 'unique-id': `eval-${key}`, data: { control: { 'unique-id': key }, 'evaluated-at': '2026-12-30T12:00:00Z', ...data } });

const EVALUATIONS = [
  evaluation('ccc-core-cn09', {
    status: 'not-met',
    findings: [{ check: 'AR02', description: 'The trail cannot be turned off', cause: 'it can' }],
    passed: [{ check: 'integrity', description: 'The chain verifies' }],
  }),
  evaluation('ccc-logging-cn08', { status: 'met' }),
];

let calls: string[];
let answers: Record<string, () => Response>;

beforeEach(() => {
  calls = [];
  answers = {
    'GET /api/v1/topology/calm': () => Response.json({ nodes: [{ 'unique-id': 'rack' }, { 'unique-id': 'mixer', controls: CONTROLS }] }),
    'POST /api/v1/records/controls': () => Response.json({ evaluations: EVALUATIONS, controls: CONTROLS }),
  };
  vi.stubGlobal('fetch', async (request: Request) => {
    const call = `${request.method} ${new URL(request.url).pathname}`;
    calls.push(call);
    return answers[call]?.() ?? new Response('not found', { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const open = () =>
  render(
    <MemoryRouter>
      <ControlsPage />
    </MemoryRouter>,
  );
const row = (id: string) => screen.getByRole('link', { name: id }).closest('li')!;

describe('Controls', () => {
  it('shows the controls without reading the trail, and evaluates them when asked', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('list', { name: 'Controls' });
    expect(calls).toEqual(['GET /api/v1/topology/calm']);
    expect(within(row('CCC.Core.CN09')).getByText('Not evaluated')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Download' }).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Evaluate' }));
    await within(row('CCC.Core.CN09')).findByText('Met in part');
    expect(within(row('CCC.Core.CN09')).getByText('The trail cannot be turned off')).toBeTruthy();
    expect(within(row('CCC.Core.CN09')).getByText('The chain verifies')).toBeTruthy();
    expect(within(row('CCC.Logging.CN08')).getByText('Met')).toBeTruthy();
    expect(within(row('CCC.Core.CN11')).getByText('Operator')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Download' }).disabled).toBe(false);
  });

  it('says why an evaluation was refused, and keeps the controls', async () => {
    answers['POST /api/v1/records/controls'] = () => new Response('the attempt could not be recorded', { status: 503 });
    const user = userEvent.setup();
    open();
    await screen.findByRole('list', { name: 'Controls' });
    await user.click(screen.getByRole('button', { name: 'Evaluate' }));
    expect(await screen.findByText(/the attempt could not be recorded/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Controls' })).toBeTruthy();
  });

  it('says that the trail is off, or that no scenario is active', async () => {
    answers['GET /api/v1/topology/calm'] = () => Response.json({ nodes: [{ 'unique-id': 'mixer' }] });
    const { unmount } = open();
    expect(await screen.findByText(/The audit trail is off/)).toBeTruthy();
    unmount();
    answers['GET /api/v1/topology/calm'] = () => new Response('No active scenario', { status: 404 });
    open();
    expect(await screen.findByText(/No scenario is active/)).toBeTruthy();
  });

  it('tells a control met in part from one that nothing covers', () => {
    const none = { ...EVALUATIONS[0], data: { ...EVALUATIONS[0].data, passed: [] } };
    expect(resultOf(false, none as never).label).toBe('Not met');
    expect(resultOf(false, { data: { status: 'not-applicable' } } as never).label).toBe('Not in scope');
  });
});

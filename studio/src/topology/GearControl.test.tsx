import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { drawPaused, GearControl, injectBody, stateText, type GearState, type GearStates } from './GearControl';

type Call = { method: string; path: string; body: string };

let calls: Call[];
let answer: (path: string) => Response;

beforeEach(() => {
  calls = [];
  answer = (path) =>
    path.endsWith('/inject')
      ? Response.json({ rack: 'rack-1', gear: 'codec', port: 'in', flux_id: '019b3c2a-7d10-7c4e-9a51-2f0c8e6d1b77' })
      : Response.json({ rack: 'rack-1', gears: [] });
  vi.stubGlobal('fetch', async (r: Request) => {
    const path = new URL(r.url).pathname;
    calls.push({ method: r.method, path, body: await r.text() });
    return answer(path);
  });
});

afterEach(() => vi.unstubAllGlobals());

const RUNNING: GearState = { gear: 'codec', type: 'codec_iso8583', state: 'running', inputs: ['in'] };

function show(state: GearState | undefined, canWrite = true, onChanged = vi.fn()) {
  render(
    <MemoryRouter>
      <GearControl rack="rack-1" gear="codec" state={state} canWrite={canWrite} onChanged={onChanged} />
    </MemoryRouter>,
  );
  return onChanged;
}

describe('the state of a gear', () => {
  it('says who paused it, when and why, and why a start failed', () => {
    expect(stateText(RUNNING)).toBe('Running since the scenario applied');
    const paused = stateText({ ...RUNNING, state: 'paused', by: 'operator', since: '2026-12-20T10:00:00Z', reason: 'quiet hour', error: 'no port' });
    expect(paused).toMatch(/^Paused by operator on .+: quiet hour\. The last start failed: no port$/);
    expect(stateText({ ...RUNNING, since: '2026-12-20T10:00:00Z', by: 'operator' })).toMatch(/^Running, started again by operator on /);
  });

  it('shows nothing before the Rack answers, and no control to a reader', () => {
    show(undefined);
    expect(screen.queryByRole('group', { name: 'Gear state' })).toBeNull();
    show({ ...RUNNING, state: 'paused' }, false);
    expect(screen.getByText('paused')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('pausing and resuming a gear', () => {
  it('pauses after a confirmation, with the reason, and offers to resume a paused one', async () => {
    const user = userEvent.setup();
    const changed = show(RUNNING);
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    const dialog = screen.getByRole('dialog', { name: 'Pause codec' });
    expect(dialog.textContent).toContain('waits in its stream');
    expect(calls).toHaveLength(0);
    await user.type(within(dialog).getByLabelText(/Why/), 'quiet hour');
    await user.click(within(dialog).getByRole('button', { name: 'Pause' }));
    expect(await screen.findByText('Paused codec.')).toBeTruthy();
    expect(calls[0]).toEqual({ method: 'POST', path: '/api/v1/racks/rack-1/gears/codec/pause', body: '{"reason":"quiet hour"}' });
    expect(changed).toHaveBeenCalled();
  });

  it('says what the Mixer refused', async () => {
    answer = () => Response.json({ code: 'start_failed', error: 'the gear did not start' }, { status: 500 });
    const user = userEvent.setup();
    show({ ...RUNNING, state: 'paused' });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(within(screen.getByRole('dialog')).getByText(/does not survive/)).toBeTruthy();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resume' }));
    expect((await screen.findByRole('alert')).textContent).toContain('the gear did not start');
  });
});

describe('injecting a message', () => {
  it('builds the payload from hex, text or JSON fields', () => {
    expect(injectBody('hex', '08 00 82 20')).toEqual({ body: { payload_hex: '08008220' } });
    expect(injectBody('hex', '080').error).toContain('pairs of hex digits');
    expect(injectBody('text', 'hello')).toEqual({ body: { payload_text: 'hello' } });
    expect(injectBody('data', '{"a": 1}')).toEqual({ body: { data: { a: 1 } } });
    expect(injectBody('data', '[1]').error).toContain('JSON object');
    expect(injectBody('data', '{').error).toContain('not valid JSON');
  });

  it('sends a message to the port chosen and names it by its flux ID', async () => {
    const user = userEvent.setup();
    show(RUNNING);
    await user.click(screen.getByRole('button', { name: 'Inject a message' }));
    const dialog = screen.getByRole('dialog', { name: 'Inject a message into codec' });
    await user.type(within(dialog).getByLabelText('Message'), '0800 8220');
    await user.click(within(dialog).getByRole('button', { name: 'Inject' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls[0]).toEqual({ method: 'POST', path: '/api/v1/racks/rack-1/gears/codec/ports/in/inject', body: '{"payload_hex":"08008220"}' });
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('019b3c2a-7d10-7c4e-9a51-2f0c8e6d1b77');
    expect(within(status).getByRole('link', { name: 'Its log lines' }).getAttribute('href')).toBe('/logs?msg=019b3c2a-7d10-7c4e-9a51-2f0c8e6d1b77');
  });

  it('keeps the dialog open with the reason when the input or the gear refuses', async () => {
    answer = () => Response.json({ code: 'process_failed', error: 'field 3 is missing' }, { status: 422 });
    const user = userEvent.setup();
    show(RUNNING);
    await user.click(screen.getByRole('button', { name: 'Inject a message' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Message'), 'abc');
    await user.click(within(dialog).getByRole('button', { name: 'Inject' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('pairs of hex digits');
    expect(calls).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText('Message'));
    await user.type(within(dialog).getByLabelText('Message'), '0800');
    await user.click(within(dialog).getByRole('button', { name: 'Inject' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('field 3 is missing');
  });

  it('does not offer injection into a paused gear', () => {
    show({ ...RUNNING, state: 'paused' });
    expect((screen.getByRole('button', { name: 'Inject a message' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the paused mark on the drawing', () => {
  it('marks a paused gear and removes the mark when it runs again', () => {
    document.body.innerHTML = '<svg><g class="calm-node" data-node-id="n1"><rect x="10" y="20" width="100" height="40"></rect></g></svg>';
    const svg = document.querySelector('svg')!;
    const info = new Map([['n1', { kind: 'gear', name: 'codec', rack: 'rack-1' }]]);
    const states = (state: 'running' | 'paused'): GearStates => new Map([['rack-1', new Map([['codec', { ...RUNNING, state }]])]]);
    drawPaused(svg, info, states('paused'));
    expect(svg.querySelector('.calm-paused-mark text')?.textContent).toBe('PAUSED');
    expect(svg.querySelector('g.calm-node')?.classList.contains('calm-paused')).toBe(true);
    drawPaused(svg, info, states('running'));
    expect(svg.querySelector('.calm-paused-mark')).toBeNull();
    expect(svg.querySelector('g.calm-node')?.classList.contains('calm-paused')).toBe(false);
  });
});

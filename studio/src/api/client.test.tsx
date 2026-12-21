import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RetryNotice } from '../shell/RetryNotice';
import { fetchRetrying, RETRY_BUDGET_MS, retryingNow } from './client';

const busy = (seconds: string | null) => new Response('no Mixer holds the write lease', { status: 503, headers: seconds ? { 'Retry-After': seconds } : {} });

// sender answers with each response in turn, and keeps the bodies it was sent.
function sender(...answers: Response[]) {
  const bodies: string[] = [];
  const send = vi.fn(async (r: Request) => {
    bodies.push(await r.text());
    return answers.shift() ?? new Response('done');
  });
  return { send, bodies };
}

const write = () => new Request('http://mixer/api/v1/racks/x/approve', { method: 'POST', body: '{"a":1}' });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a request the Mixers cannot apply yet', () => {
  it('is sent again, with its body, after Retry-After', async () => {
    const { send, bodies } = sender(busy('2'), busy('2'), new Response('ok'));
    const answer = fetchRetrying(write(), send);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(retryingNow()).toBe(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await answer).status).toBe(200);
    expect(bodies).toEqual(['{"a":1}', '{"a":1}', '{"a":1}']);
    expect(retryingNow()).toBe(0);
  });

  it('is not sent again without Retry-After, nor after another status', async () => {
    for (const r of [busy(null), new Response('bad', { status: 400 }), new Response('ok')]) {
      const { send } = sender(r);
      const answer = await fetchRetrying(write(), send);
      expect(answer.status).toBe(r.status);
      expect(send).toHaveBeenCalledTimes(1);
    }
    expect(retryingNow()).toBe(0);
  });

  it('gives the last answer when the budget runs out', async () => {
    const answers = Array.from({ length: 100 }, () => busy('10'));
    const { send } = sender(...answers);
    const answer = fetchRetrying(write(), send);
    await vi.advanceTimersByTimeAsync(RETRY_BUDGET_MS + 10_000);
    const r = await answer;
    expect(r.status).toBe(503);
    // The first send, then one every 10 s up to the end of the budget.
    expect(send.mock.calls.length).toBe(RETRY_BUDGET_MS / 10_000 + 1);
    expect(retryingNow()).toBe(0);
  });

  it('stops waiting when the page gives up the request', async () => {
    const ctl = new AbortController();
    const { send } = sender(busy('5'));
    const answer = fetchRetrying(new Request('http://mixer/x', { method: 'POST', body: 'b', signal: ctl.signal }), send);
    await vi.advanceTimersByTimeAsync(0);
    ctl.abort();
    expect((await answer).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(1);
    expect(retryingNow()).toBe(0);
  });

  it('is shown in the header while it waits', async () => {
    render(<RetryNotice />);
    expect(screen.queryByLabelText('Requests waiting')).toBeNull();
    const { send } = sender(busy('1'), new Response('ok'));
    const answer = fetchRetrying(write(), send);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByLabelText('Requests waiting').textContent).toBe('The Mixers cannot answer yet. Studio sends the request again.');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await answer;
    expect(screen.queryByLabelText('Requests waiting')).toBeNull();
  });
});

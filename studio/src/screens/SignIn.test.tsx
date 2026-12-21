import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../session/SessionProvider';
import { ThemeProvider } from '../theme/ThemeProvider';
import { SignIn } from './SignIn';

// The page of a test is on the local machine. A page from another host is
// made by replacing what the screen asks.
const where = vi.hoisted(() => ({ inClear: false }));
vi.mock('../session/crossesInClear', () => ({ crossesInClear: () => where.inClear }));

function signInScreen() {
  return render(
    <ThemeProvider>
      <SessionProvider>
        <SignIn />
      </SessionProvider>
    </ThemeProvider>,
  );
}

let answer: Response;

beforeEach(() => {
  where.inClear = false;
  answer = new Response(null, { status: 204 });
  vi.stubGlobal('fetch', async (request: Request) => {
    if (request.method === 'GET') return Response.json({ active: false });
    return answer;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sign-in screen', () => {
  it('says where the token comes from', async () => {
    signInScreen();
    const field = await screen.findByLabelText('API token');
    const hint = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('api.auth_token');
    expect(hint?.textContent).toContain('The operator of the Mixer gives it to you.');
  });

  it('warns when the token would cross the network in clear text', async () => {
    where.inClear = true;
    signInScreen();
    expect((await screen.findByRole('note', { name: 'Connection' })).textContent).toContain('not on HTTPS');
    // A warning is not a failure: the only alert is a refused sign-in.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gives no warning on the local machine or on HTTPS', async () => {
    signInScreen();
    await screen.findByLabelText('API token');
    expect(screen.queryByRole('note', { name: 'Connection' })).toBeNull();
  });

  it('says how long to wait when there were too many attempts', async () => {
    answer = new Response('too many sign-in attempts', { status: 429, headers: { 'Retry-After': '60' } });
    const user = userEvent.setup();
    signInScreen();
    await user.type(await screen.findByLabelText('API token'), 'good');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Too many sign-in attempts. Try again in 60 seconds.');
  });
});

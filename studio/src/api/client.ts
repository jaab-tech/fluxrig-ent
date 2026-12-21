import createClient, { type Middleware } from 'openapi-fetch';

import type { paths } from './schema';

// The Mixer's console header: a write that a session cookie authenticates must
// carry it, so a page of another site cannot make the browser write.
export const CONSOLE_HEADER = 'X-Fluxrig-Console';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

type Listener = () => void;
const unauthorized = new Set<Listener>();

// onUnauthorized registers a function that runs when the Mixer refuses a
// request for want of a session. It returns a function that removes it.
export function onUnauthorized(fn: Listener): () => void {
  unauthorized.add(fn);
  return () => unauthorized.delete(fn);
}

// signalUnauthorized tells Studio that the Mixer refused a request for want
// of a session, for the calls that do not go through the typed client.
export function signalUnauthorized(): void {
  unauthorized.forEach((fn) => fn());
}

// checkSessionAfterStreamError asks the Mixer whether the session is still
// open. A stream that an expired session closes ends with a 401 the page
// cannot read, so a broken stream asks, and a closed session sends the
// operator back to sign in.
export function checkSessionAfterStreamError(): void {
  void fetch('/api/v1/session', { credentials: 'same-origin' })
    .then((r) => r.json() as Promise<{ active?: boolean }>)
    .then((s) => {
      if (s.active === false) signalUnauthorized();
    })
    .catch(() => undefined);
}

// RETRY_BUDGET_MS is how long Studio keeps sending a request again while
// the Mixers cannot apply it yet: no Mixer holds the write lease, or the bus is
// electing a leader. The Mixer marks such an answer with Retry-After, and the
// request was not applied, so sending it again is safe. The budget covers a
// lease that expires (30 s by default) and a Mixer that takes it.
export const RETRY_BUDGET_MS = 60_000;

const retrying = new Set<(waiting: number) => void>();
let waiting = 0;

// onRetrying registers a function that runs with the number of requests that
// wait to be sent again. It returns a function that removes it.
export function onRetrying(fn: (waiting: number) => void): () => void {
  retrying.add(fn);
  return () => retrying.delete(fn);
}

export function retryingNow(): number {
  return waiting;
}

function setWaiting(delta: number) {
  waiting += delta;
  retrying.forEach((fn) => fn(waiting));
}

function pause(ms: number, signal: AbortSignal | null): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve(true);
    }, ms);
    const stop = () => {
      clearTimeout(t);
      resolve(false);
    };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

// retryAfterMs reads Retry-After in seconds. Null when the answer has none:
// only an answer that says it may be retried is sent again.
function retryAfterMs(response: Response): number | null {
  if (response.status !== 503) return null;
  const v = Number(response.headers.get('Retry-After'));
  return Number.isFinite(v) && v > 0 ? v * 1000 : null;
}

// fetchRetrying sends a request, and sends it again while the Mixer answers 503
// with Retry-After, for at most RETRY_BUDGET_MS. Then it gives the last answer,
// so the page shows the Mixer's words.
export async function fetchRetrying(request: Request, send: (r: Request) => Promise<Response> = (r) => globalThis.fetch(r)): Promise<Response> {
  const started = Date.now();
  const original = request.clone();
  let response = await send(request);
  let counted = false;
  try {
    for (;;) {
      const wait = retryAfterMs(response);
      if (wait === null || Date.now() - started + wait > RETRY_BUDGET_MS) return response;
      if (!counted) {
        counted = true;
        setWaiting(1);
      }
      if (!(await pause(wait, request.signal))) return response;
      response = await send(original.clone());
    }
  } finally {
    if (counted) setWaiting(-1);
  }
}

const middleware: Middleware = {
  onRequest({ request }) {
    if (!SAFE_METHODS.has(request.method)) {
      request.headers.set(CONSOLE_HEADER, '1');
    }
    return request;
  },
  onResponse({ request, response }) {
    // A refused sign-in is an answer to the form, not an expired session.
    const isSignIn = request.method === 'POST' && new URL(request.url).pathname.endsWith('/session');
    if (response.status === 401 && !isSignIn) {
      unauthorized.forEach((fn) => fn());
    }
    return response;
  },
};

// The base is absolute because a Request cannot take a relative URL outside a
// browser, and Studio is always served from the Mixer it talks to.
export const api = createClient<paths>({
  baseUrl: new URL('/api/v1', window.location.origin).href,
  credentials: 'same-origin',
  // fetch is read at call time, so a test can replace it.
  fetch: (request) => fetchRetrying(request),
});
api.use(middleware);

// describeError turns what a failed call gave back into one line for a person.
export function describeError(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim() !== '') {
    return error.trim();
  }
  // A JSON refusal, such as {"code": "unknown_gear", "error": "..."}.
  if (error && typeof error === 'object' && 'error' in error) {
    const text = (error as { error?: unknown }).error;
    if (typeof text === 'string' && text.trim() !== '') return text.trim();
  }
  return fallback;
}

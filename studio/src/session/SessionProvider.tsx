import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { api, describeError, onUnauthorized } from '../api/client';
import { tooManyAttempts } from './tooManyAttempts';

// A session writes, as the API token does, or only reads. The Mixer refuses a
// reader every write and every read of the audit trail; Studio hides
// them so a reader does not meet the refusal.
export type Scope = 'read' | 'write';

export type SessionState =
  | { status: 'checking' }
  | { status: 'signed-in'; scope: Scope }
  | { status: 'signed-out'; reason?: string };

type SessionApi = {
  state: SessionState;
  // signIn resolves to an error message when the token is refused, or to null.
  signIn: (token: string) => Promise<string | null>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<SessionApi | null>(null);

export const EXPIRED = 'Your session ended. Sign in again.';
const UNREACHABLE = 'The Mixer cannot be reached.';

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'checking' });

  // ask reads the session from the Mixer: its scope, false without one, or
  // null when the Mixer cannot be reached. It sets nothing: the caller applies
  // the answer when it arrives. A Mixer that gives no scope has none to give,
  // and its sessions write.
  const ask = useCallback(async (): Promise<Scope | false | null> => {
    try {
      const { data } = await api.GET('/session');
      if (data?.active !== true) return false;
      return data.scope === 'read' ? 'read' : 'write';
    } catch {
      return null;
    }
  }, []);

  const apply = useCallback((scope: Scope | false | null) => {
    setState((prev) => {
      if (scope === null) return { status: 'signed-out', reason: UNREACHABLE };
      if (scope) return { status: 'signed-in', scope };
      // A session that was live and is no longer says why; a first visit does not.
      if (prev.status === 'signed-in') return { status: 'signed-out', reason: EXPIRED };
      // A refused call may have signed the page out already: keep its reason.
      return prev.status === 'signed-out' ? prev : { status: 'signed-out' };
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void ask().then((scope) => {
      if (!cancelled) apply(scope);
    });
    return () => {
      cancelled = true;
    };
  }, [ask, apply]);

  useEffect(
    () =>
      onUnauthorized(() => {
        setState((prev) => (prev.status === 'signed-in' ? { status: 'signed-out', reason: EXPIRED } : prev));
      }),
    [],
  );

  // A tab left in the background may come back after the session ended.
  useEffect(() => {
    const onFocus = () => {
      void ask().then(apply);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [ask, apply]);

  const signIn = useCallback(async (token: string) => {
    try {
      const { response, error } = await api.POST('/session', { body: { token } });
      if (response.status === 204) {
        setState({ status: 'signed-in', scope: 'write' });
        return null;
      }
      if (response.status === 401) return 'The token is not valid.';
      // The Mixer limits sign-in attempts, the right token included: say how long to wait.
      if (response.status === 429) return tooManyAttempts(response.headers.get('Retry-After'));
      return describeError(error, 'The Mixer refused the sign-in.');
    } catch {
      return UNREACHABLE;
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.DELETE('/session');
    } finally {
      setState({ status: 'signed-out' });
    }
  }, []);

  const value = useMemo(() => ({ state, signIn, signOut }), [state, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

// useCanWrite says whether the session may change anything. A reader gets no
// write control, no load run and no audit trail. Outside a SessionProvider (a
// screen tested alone) it says yes: hiding a control is for the reader's sake,
// and the Mixer refuses a reader whatever the page shows.
export function useCanWrite(): boolean {
  const ctx = useContext(SessionContext);
  if (!ctx) return true;
  return ctx.state.status === 'signed-in' && ctx.state.scope === 'write';
}

export function useSession(): SessionApi {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession needs a SessionProvider above it');
  }
  return ctx;
}

import { useEffect, useState, type FormEvent } from 'react';

import { ErrorBanner } from '../components/ErrorBanner';
import { Logo } from '../components/Logo';
import { crossesInClear } from '../session/crossesInClear';
import { useSession } from '../session/SessionProvider';
import { signInURL } from '../session/signInURL';

export function SignIn({ reason }: { reason?: string }) {
  const [url] = useState(() => signInURL());
  return url ? <SignInElsewhere url={url} reason={reason} /> : <SignInWithToken reason={reason} />;
}

// SignInElsewhere sends the browser to the sign-in page that the Mixer names.
// A first visit goes there at once. A session that ended says why first, so the
// reader is not sent away without a word.
function SignInElsewhere({ url, reason }: { url: string; reason?: string }) {
  useEffect(() => {
    if (!reason) window.location.assign(url);
  }, [url, reason]);
  return (
    <main className="grid min-h-screen place-items-center bg-base-200 p-6">
      <div className="card w-full max-w-sm gap-4 bg-base-100 p-6 shadow-sm">
        <Logo className="h-10 w-auto self-start" />
        <h1 className="text-xl font-semibold">Sign in to fluxrig Studio</h1>
        {reason ? <ErrorBanner message={reason} /> : null}
        <a className="btn btn-primary" href={url}>
          Sign in
        </a>
      </div>
    </main>
  );
}

function SignInWithToken({ reason }: { reason?: string }) {
  const { signIn } = useSession();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [inClear] = useState(() => crossesInClear());

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    // A token that was pasted often carries a space or a line break.
    const failure = await signIn(token.trim());
    setBusy(false);
    if (failure) {
      setError(failure);
    } else {
      // The token lives in the form only until the Mixer has turned it into a cookie.
      setToken('');
    }
  }

  const shown = error ?? reason;
  return (
    <main className="grid min-h-screen place-items-center bg-base-200 p-6">
      <form onSubmit={submit} className="card w-full max-w-sm gap-4 bg-base-100 p-6 shadow-sm">
        <Logo className="h-10 w-auto self-start" />
        <h1 className="text-xl font-semibold">Sign in to fluxrig Studio</h1>
        {shown ? <ErrorBanner message={shown} /> : null}
        {inClear ? (
          // Not an alert: it is true before anything fails, and a sign-in error must stay the only alert.
          <div role="note" aria-label="Connection" className="alert alert-warning py-2 text-sm">
            <span>This page is not on HTTPS. The token crosses the network in clear text.</span>
          </div>
        ) : null}
        <label className="form-control gap-1">
          <span className="label-text">API token</span>
          <input
            type={reveal ? 'text' : 'password'}
            // The browser must not fill this with a password it saved: the token is not one.
            autoComplete="new-password"
            spellCheck={false}
            autoCapitalize="off"
            required
            className="input input-bordered w-full"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            aria-describedby="token-source"
          />
        </label>
        {/* Outside the label, so that the name of the field stays "API token". */}
        <p id="token-source" className="-mt-3 text-xs text-base-content/70">
          The token is <code>api.auth_token</code> in the configuration of the Mixer. The operator of the Mixer gives it to you.
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" className="checkbox checkbox-sm" checked={reveal} onChange={(e) => setReveal(e.target.checked)} />
          Show the token
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy || token.trim() === ''}>
          Sign in
        </button>
      </form>
    </main>
  );
}

// The Mixer names a sign-in page of its own origin in a meta element when the
// binary that serves Studio sets one, for example the page of an
// extension that sends a link by email. Without it, Studio asks for the
// API token.
export const SIGN_IN_META = 'fluxrig-sign-in-url';

// signInURL gives that page, or null. A value that is not a path of this
// origin is ignored, so the page never sends a browser to another site.
export function signInURL(doc: Document = document): string | null {
  const value = doc.querySelector<HTMLMetaElement>(`meta[name="${SIGN_IN_META}"]`)?.content ?? '';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  return value;
}

// The binary that serves Studio can name a page that explains what to look
// at, such as the start page of a demo, in a meta element. Studio links to it
// from its header, so a visitor finds it again after leaving it.
export const GUIDE_META = 'fluxrig-guide-url';
export const GUIDE_LABEL_META = 'fluxrig-guide-label';

// The documentation of fluxrig, for every Studio.
export const DOCS_URL = 'https://fluxrig.org/docs/';

export type Guide = { url: string; label: string };

// guide gives that page and the text of its link, or null. A value that is
// not a path of this origin is ignored, so the link never leaves the Mixer.
export function guide(doc: Document = document): Guide | null {
  const meta = (name: string) => doc.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
  const url = meta(GUIDE_META);
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return null;
  return { url, label: meta(GUIDE_LABEL_META).trim() || 'Guide' };
}

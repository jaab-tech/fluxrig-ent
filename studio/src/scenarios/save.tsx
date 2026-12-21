import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';

import { api, describeError } from '../api/client';
import { SCENARIO_SAVED } from '../events';
import { holdUnsaved, LEAVE } from '../leave';
import { useActivation } from './activation';

export type Saved = { name: string; tag: string; urn: string; hash: string; text: string };

// uploadScenario files a document as the version it declares. It answers with
// what was filed, or with why it was not.
export async function uploadScenario(text: string): Promise<{ saved: Saved } | { failure: string }> {
  try {
    const { data, error, response } = await api.POST('/scenarios', {
      body: text,
      bodySerializer: (b) => b as string,
      headers: { 'Content-Type': 'application/yaml' },
    });
    if (data) {
      window.dispatchEvent(new Event(SCENARIO_SAVED));
      return { saved: { name: data.name ?? '', tag: data.tag ?? '', urn: data.urn ?? '', hash: data.hash ?? '', text } };
    }
    if (response.status === 409) return { failure: 'This version already names other content. Choose another version.' };
    return { failure: describeError(error, `The Mixer refused the upload (${response.status}).`) };
  } catch {
    return { failure: 'The Mixer cannot be reached.' };
  }
}

// What was just saved, with the two things to do next: look at it, or activate it.
export function SavedNotice({ saved }: { saved: Saved }) {
  const { ask, dialog, notice, result } = useActivation();
  return (
    <div className="flex flex-col gap-2">
      <div role="status" aria-label="Saved version" className="alert alert-success">
        <span>Saved as {saved.urn}.</span>
        <span className="flex gap-2">
          <Link className="btn btn-sm" to={`/scenarios/${encodeURIComponent(saved.name)}?v=${encodeURIComponent(saved.tag)}`}>
            Open it
          </Link>
          <button type="button" className="btn btn-sm btn-primary" disabled={result?.ok === true} onClick={() => ask(saved)}>
            Activate it
          </button>
        </span>
      </div>
      {notice}
      {dialog}
    </div>
  );
}

export { LEAVE };

// useLeaveGuard asks before changes that are not saved are thrown away: on a
// click on a link of Studio, and on a reload or a close of the tab.
export function useLeaveGuard(): { setDirty: (d: boolean) => void; mayLeave: () => boolean } {
  const [dirty, setDirty] = useState(false);
  const mayLeave = useCallback(() => !dirty || window.confirm(LEAVE), [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const release = holdUnsaved();
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    // Capture, so that this runs before the router handles the click.
    const click = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.('a[href]');
      if (!link || link.getAttribute('target') === '_blank') return;
      if (!window.confirm(LEAVE)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', click, true);
    return () => {
      release();
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);
  return { setDirty, mayLeave };
}

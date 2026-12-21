import { useEffect, useState } from 'react';

import { api } from '../api/client';
import type { components } from '../api/schema';

export type Issue = components['schemas']['api.ScenarioIssue'];
type Result = components['schemas']['api.ScenarioValidation'];

// How long the typing has to stop before the Mixer is asked.
export const VALIDATE_DELAY_MS = 400;

export type Validation =
  | { status: 'checking' }
  | { status: 'ready'; valid: boolean; name: string; tag: string; issues: Issue[] }
  // A Mixer that cannot check a document without storing it.
  | { status: 'unavailable' }
  | { status: 'failed'; message: string };

// A check asks the Mixer about one text, and answers with what it found.
export type Check = (text: string) => Promise<Validation>;

// checkScenario asks the Mixer to check a scenario document, with the rules of
// the upload.
export const checkScenario: Check = async (text) => {
  try {
    const { data, response } = await api.POST('/scenarios/validate', {
      body: text,
      bodySerializer: (b) => b as string,
      headers: { 'Content-Type': 'application/yaml' },
    });
    if (data) {
      const r = data as Result;
      return { status: 'ready', valid: r.valid === true, name: r.name ?? '', tag: r.tag ?? '', issues: r.issues ?? [] };
    }
    if (response.status === 404 || response.status === 405) return { status: 'unavailable' };
    return { status: 'failed', message: `The document could not be checked (${response.status}).` };
  } catch {
    return { status: 'failed', message: 'The Mixer cannot be reached.' };
  }
};

// useValidation asks the Mixer to check the document each time the typing
// stops. The answer is only ever about the text it was asked for: until then
// it says that it is checking. A check that changes (another name or tag to
// file under) asks again.
export function useValidation(text: string, delay = VALIDATE_DELAY_MS, check: Check = checkScenario): Validation {
  const [answer, setAnswer] = useState<{ text: string; check: Check; value: Validation } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void check(text).then((value) => {
        if (!cancelled) setAnswer({ text, check, value });
      });
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text, delay, check]);
  return answer?.text === text && answer.check === check ? answer.value : { status: 'checking' };
}

// What the Mixer found, errors first as it orders them. A line is a button that
// takes the editor there.
export function IssueList({ validation, onLine, noun = 'scenario' }: { validation: Validation; onLine?: (line: number) => void; noun?: string }) {
  if (validation.status === 'checking') {
    return (
      <p className="flex items-center gap-2 text-sm text-base-content/70">
        <span className="loading loading-spinner loading-xs" aria-hidden /> Checking the {noun}.
      </p>
    );
  }
  if (validation.status === 'unavailable') {
    return <p className="text-sm text-base-content/70">This Mixer cannot check while you type. It checks when you save.</p>;
  }
  if (validation.status === 'failed') return <p className="text-sm text-error">{validation.message}</p>;
  const errors = validation.issues.filter((i) => i.severity === 'error').length;
  const warnings = validation.issues.length - errors;
  if (validation.issues.length === 0) {
    return <p className="text-sm text-success">The Mixer finds nothing wrong.</p>;
  }
  return (
    <section aria-label="Findings" className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold">
        {errors > 0 ? `${errors} ${errors === 1 ? 'error' : 'errors'}` : 'No errors'}
        {warnings > 0 ? `, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : ''}
      </h3>
      <ul className="flex max-h-48 flex-col gap-1 overflow-auto">
        {validation.issues.map((i, n) => (
          <li key={n} className="flex items-start gap-2 text-sm">
            <span className={`badge badge-sm shrink-0 ${i.severity === 'error' ? 'badge-error' : 'badge-warning'}`}>{i.severity}</span>
            {i.line && onLine ? (
              <button type="button" className="link shrink-0 font-mono text-xs" onClick={() => onLine(i.line as number)}>
                line {i.line}
              </button>
            ) : i.line ? (
              <span className="shrink-0 font-mono text-xs">line {i.line}</span>
            ) : null}
            <span className="break-words">{i.message}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

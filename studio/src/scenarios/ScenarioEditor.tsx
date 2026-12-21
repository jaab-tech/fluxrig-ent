import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { Crumbs } from '../components/Page';
import { CodeEditor } from '../components/CodeEditor';
import { DiffView } from '../components/CodeView';
import { ErrorBanner } from '../components/ErrorBanner';
import { useScenarioText, useScenarios } from './data';
import { SavedNotice, uploadScenario, useLeaveGuard, type Saved } from './save';
import { IssueList, useValidation } from './validation';
import { freeVersion, header, tagOf, withVersion } from './yamlDoc';

// The whole document of a scenario, edited as it is. The Mixer checks it while
// it is typed, with the rules of the upload, and saving files a new version.
function Editor({ name, tag, original, onDirty }: { name: string; tag: string; original: string; onDirty: (d: boolean) => void }) {
  const { state: scenarios, reload } = useScenarios();
  const [text, setText] = useState(original);
  // The operator's own version, once typed or saved; until then the proposal.
  const [typed, setTyped] = useState<string | null>(null);
  const [jump, setJump] = useState<{ line: number; n: number } | null>(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const declared = useMemo(() => header(text), [text]);
  const base = useMemo(() => header(original), [original]);
  const fileName = declared.name || name;
  const tags = useMemo(
    () => (scenarios.status === 'ready' ? scenarios.value.filter((v) => v.name === fileName).map((v) => v.tag) : []),
    [scenarios, fileName],
  );
  // A version written in the document by hand counts; else the next free one.
  const byHand = declared.version !== '' && declared.version !== base.version;
  const version = typed ?? (byHand ? declared.version : freeVersion(base.version, tags));
  const final = useMemo(() => withVersion(text, version), [text, version]);
  const validation = useValidation(final);

  const isSaved = saved !== null && saved.text === final;
  const dirty = text !== original && !isSaved;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const checked = validation.status === 'unavailable' || (validation.status === 'ready' && validation.valid);
  const marks = useMemo(() => (validation.status === 'ready' ? validation.issues : []), [validation]);
  // The marks stay while the Mixer checks the next text, so they do not flicker.
  const [lastMarks, setLastMarks] = useState(marks);
  if (validation.status === 'ready' && lastMarks !== marks) setLastMarks(marks);

  function edit(next: string) {
    if (header(next).version !== declared.version) setTyped(null);
    setFailure(null);
    setText(next);
  }

  async function save() {
    setBusy(true);
    setFailure(null);
    const answer = await uploadScenario(final);
    setBusy(false);
    if ('failure' in answer) return setFailure(answer.failure);
    setTyped(version);
    setSaved(answer.saved);
    reload();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          New version
          <input aria-label="New version" className="input input-bordered input-sm w-32 font-mono" value={version} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <span className="text-sm text-base-content/70">
          Saves as{' '}
          <span className="font-mono">
            {validation.status === 'ready' && validation.name ? validation.name : fileName}:{tagOf(version)}
          </span>
        </span>
        <button type="button" className="btn btn-sm btn-outline ml-auto" disabled={text === original} onClick={() => setReview((r) => !r)}>
          {review ? 'Hide changes' : 'Review changes'}
        </button>
        <button type="button" className="btn btn-sm btn-primary" disabled={!dirty || !checked || version.trim() === '' || busy} onClick={() => void save()}>
          Save as new version
        </button>
      </div>
      {fileName !== name ? (
        <p className="text-sm text-warning">
          The document is named {fileName}, not {name}: saving files it as another scenario.
        </p>
      ) : null}
      {failure ? <ErrorBanner message={failure} /> : null}
      {saved && isSaved ? <SavedNotice saved={saved} /> : null}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">
          <CodeEditor initial={original} onChange={edit} marks={lastMarks} jump={jump} label={`Editor of ${name}:${tag}`} />
        </div>
        <div className="rounded-box bg-base-100 p-3 shadow-sm lg:w-80">
          <IssueList validation={validation} onLine={(line) => setJump((j) => ({ line, n: (j?.n ?? 0) + 1 }))} />
        </div>
      </div>
      {review && text !== original ? <DiffView before={original} after={final} label={`Changes from ${tag}`} /> : null}
    </div>
  );
}

export function ScenarioEditor() {
  const { name = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { state } = useScenarios();
  const versions = useMemo(() => (state.status === 'ready' ? state.value.filter((v) => v.name === name) : []), [state, name]);
  const wanted = params.get('v');
  const shown = versions.find((v) => v.tag === wanted) ?? versions.find((v) => v.active) ?? versions[0];
  const text = useScenarioText(name, shown?.tag);
  const guard = useLeaveGuard();

  return (
    <section className="flex flex-col gap-3">
      <Crumbs
        crumbs={[
          { to: '/scenarios', label: 'Scenarios' },
          { to: `/scenarios/${encodeURIComponent(name)}${shown ? `?v=${encodeURIComponent(shown.tag ?? '')}` : ''}`, label: name },
        ]}
      />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">Edit {name}</h1>
        {versions.length > 0 && shown ? (
          <label className="flex items-center gap-2 whitespace-nowrap text-sm">
            Based on
            <select
              className="select select-bordered select-sm w-auto font-mono"
              value={shown.tag}
              onChange={(e) => {
                if (guard.mayLeave()) setParams({ v: e.target.value }, { replace: true });
              }}
            >
              {versions.map((v) => (
                <option key={v.tag} value={v.tag}>
                  {v.tag}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {state.status === 'loading' || (shown && text.status === 'loading') ? <span className="loading loading-spinner" role="status" aria-label="Loading the scenario" /> : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}
      {state.status === 'ready' && !shown ? <p className="text-base-content/70">The store has no scenario named {name}.</p> : null}
      {text.status === 'failed' ? <ErrorBanner message={text.message} /> : null}
      {shown && text.status === 'ready' ? (
        <Editor key={`${name}:${shown.tag}`} name={name} tag={shown.tag ?? ''} original={text.value} onDirty={guard.setDirty} />
      ) : null}
    </section>
  );
}

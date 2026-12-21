import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { Crumbs } from '../components/Page';
import { CodeEditor } from '../components/CodeEditor';
import { DiffView } from '../components/CodeView';
import { ErrorBanner } from '../components/ErrorBanner';
import { useLeaveGuard } from '../scenarios/save';
import { IssueList, useValidation, VALIDATE_DELAY_MS } from '../scenarios/validation';
import { freeVersion, tagOf } from '../scenarios/yamlDoc';
import { specCheck, specHeader, specPath, specWithVersion, uploadSpec, useSpecs, useSpecText, versionsOf, type SavedSpec } from './data';

// The whole document of a spec, edited as it is. The Mixer checks it while it
// is typed, with the rules of the upload, and saving files a new version. A
// protocol spec carries its version in spec.version, which the field below
// writes. Lookup data declares nothing, so it is filed under this spec's name
// and the version typed.
function Editor({ name, tag, original, onDirty }: { name: string; tag: string; original: string; onDirty: (d: boolean) => void }) {
  const { state: specs, reload } = useSpecs();
  const [text, setText] = useState(original);
  const [typed, setTyped] = useState<string | null>(null);
  const [jump, setJump] = useState<{ line: number; n: number } | null>(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SavedSpec | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const declared = useMemo(() => specHeader(text), [text]);
  const base = useMemo(() => specHeader(original), [original]);
  const data = declared.data;
  const fileName = data ? name : declared.id || name;
  const tags = useMemo(() => (specs.status === 'ready' ? versionsOf(specs.value, fileName).map((v) => v.tag) : []), [specs, fileName]);
  // A version written in the document by hand counts; else the next free one.
  const byHand = !data && declared.version !== '' && declared.version !== base.version;
  const version = typed ?? (byHand ? declared.version : freeVersion(data ? tag : base.version, tags));
  const final = useMemo(() => (data ? text : specWithVersion(text, version)), [data, text, version]);
  const as = useMemo(() => (data ? { name, tag: tagOf(version) } : null), [data, name, version]);
  const check = useMemo(() => specCheck(as), [as]);
  const validation = useValidation(final, VALIDATE_DELAY_MS, check);

  const isSaved = saved !== null && saved.text === final;
  const dirty = text !== original && !isSaved;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const checked = validation.status === 'unavailable' || (validation.status === 'ready' && validation.valid);
  const marks = useMemo(() => (validation.status === 'ready' ? validation.issues : []), [validation]);
  const [lastMarks, setLastMarks] = useState(marks);
  if (validation.status === 'ready' && lastMarks !== marks) setLastMarks(marks);

  function edit(next: string) {
    if (specHeader(next).version !== declared.version) setTyped(null);
    setFailure(null);
    setText(next);
  }

  async function save() {
    setBusy(true);
    setFailure(null);
    const answer = await uploadSpec(final, as);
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
      {data ? <p className="text-sm text-base-content/70">This is lookup data: it declares no name or version, so it is filed as {name} with the version above.</p> : null}
      {fileName !== name ? (
        <p className="text-sm text-warning">
          The document is named {fileName}, not {name}: saving files it as another spec.
        </p>
      ) : null}
      <p className="text-sm text-base-content/70">A scenario that names {fileName} by its version keeps that version. Point a gear at the new one to use it.</p>
      {failure ? <ErrorBanner message={failure} /> : null}
      {saved && isSaved ? (
        <div role="status" aria-label="Saved version" className="alert alert-success">
          <span>Saved as {saved.urn}.</span>
          <Link className="btn btn-sm" to={specPath(saved.name, saved.tag)}>
            Open it
          </Link>
        </div>
      ) : null}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">
          <CodeEditor initial={original} onChange={edit} marks={lastMarks} jump={jump} label={`Editor of ${name}:${tag}`} />
        </div>
        <div className="rounded-box bg-base-100 p-3 shadow-sm lg:w-80">
          <IssueList noun="spec" validation={validation} onLine={(line) => setJump((j) => ({ line, n: (j?.n ?? 0) + 1 }))} />
        </div>
      </div>
      {review && text !== original ? <DiffView before={original} after={final} label={`Changes from ${tag}`} /> : null}
    </div>
  );
}

export function SpecEditor() {
  const { name = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { state } = useSpecs();
  const versions = useMemo(() => (state.status === 'ready' ? versionsOf(state.value, name) : []), [state, name]);
  const shown = versions.find((v) => v.tag === params.get('v')) ?? versions[0];
  const text = useSpecText(name, shown?.tag);
  const guard = useLeaveGuard();
  // The version the edit starts from stays in the address: a version saved
  // here becomes the highest, and the editor must not move to it.
  const pin = !params.get('v') && shown?.tag ? shown.tag : '';
  useEffect(() => {
    if (pin) setParams({ v: pin }, { replace: true });
  }, [pin, setParams]);

  return (
    <section className="flex flex-col gap-3">
      <Crumbs
        crumbs={[
          { to: '/specs', label: 'Specs' },
          { to: specPath(name, shown?.tag), label: name },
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
      {state.status === 'loading' || (shown && text.status === 'loading') ? <span className="loading loading-spinner" role="status" aria-label="Loading the spec" /> : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}
      {state.status === 'ready' && !shown ? <p className="text-base-content/70">The store has no spec named {name}.</p> : null}
      {text.status === 'failed' ? <ErrorBanner message={text.message} /> : null}
      {shown && text.status === 'ready' ? <Editor key={`${name}:${shown.tag}`} name={name} tag={shown.tag ?? ''} original={text.value} onDirty={guard.setDirty} /> : null}
    </section>
  );
}

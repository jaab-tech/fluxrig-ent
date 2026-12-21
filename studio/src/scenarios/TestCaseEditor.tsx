import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { Crumbs } from '../components/Page';
import { DiffView } from '../components/CodeView';
import { ErrorBanner } from '../components/ErrorBanner';
import { SchemaForm } from '../components/SchemaForm';
import { useGearCatalog } from '../topology/data';
import { useScenarioText, useScenarios } from './data';
import { SavedNotice, uploadScenario, useLeaveGuard, type Saved } from './save';
import { validate, type Issue, type Schema } from './schema';
import { IssueList, useValidation } from './validation';
import { applyEdits, freeVersion, getActiveTestCase, getTestCases, loadGears, parseScenario, problems, tagOf, version as docVersion, type Json } from './yamlDoc';

type Cases = Record<string, Json>;

// The schema of one test case, from the configuration schema of the sim_load
// gear that this Mixer runs.
function testCaseSchema(configSchema?: string): Schema | null {
  if (!configSchema) return null;
  try {
    const root = JSON.parse(configSchema) as Schema;
    const tc = root.properties?.test_cases?.additionalProperties;
    return tc && typeof tc === 'object' ? tc : null;
  } catch {
    return null;
  }
}

// Everything that is edited at once: one version of one scenario, one sim_load
// gear. It is built again, from the document, when either changes.
function Editor({ name, tag, text, gear, onDirty }: { name: string; tag: string; text: string; gear: number; onDirty: (dirty: boolean) => void }) {
  const catalog = useGearCatalog();
  const { state: scenarios, reload } = useScenarios();
  const schema = testCaseSchema(catalog?.get('sim_load')?.config_schema);

  const original = useMemo(() => {
    const doc = parseScenario(text);
    return { cases: getTestCases(doc, gear) as Cases, active: getActiveTestCase(doc, gear), version: docVersion(doc) };
  }, [text, gear]);

  const [cases, setCases] = useState<Cases>(original.cases);
  const [active, setActive] = useState(original.active);
  const [selected, setSelected] = useState<string>(Object.keys(original.cases)[0] ?? '');
  // The operator's own version, once typed or saved; until then the proposal.
  const [typed, setTyped] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const issuesByCase = useMemo(() => {
    const out: Record<string, Issue[]> = {};
    if (schema) for (const [n, v] of Object.entries(cases)) out[n] = validate(schema, v);
    return out;
  }, [schema, cases]);
  const invalid = Object.values(issuesByCase).some((l) => l.length > 0);

  const changed = JSON.stringify(cases) !== JSON.stringify(original.cases) || active !== original.active;
  const versions = useMemo(() => (scenarios.status === 'ready' ? scenarios.value.filter((v) => v.name === name) : []), [scenarios, name]);
  const version = typed ?? freeVersion(original.version, versions.map((v) => v.tag));
  const newTag = tagOf(version);
  const updated = useMemo(
    () => applyEdits(text, { gear, testCases: cases, active, version: version.trim() === '' ? undefined : version.trim() }),
    [text, gear, cases, active, version],
  );

  // What is saved is no longer pending; a later edit is.
  const isSaved = saved !== null && saved.text === updated;
  const taken = !isSaved && versions.some((v) => v.tag === newTag);
  const dirty = changed && !isSaved;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  // The Mixer checks the document as it would be saved.
  const validation = useValidation(updated);
  const checked = validation.status === 'unavailable' || (validation.status === 'ready' && validation.valid);

  const setCase = (n: string, v: unknown) => setCases((c) => ({ ...c, [n]: (v ?? {}) as Json }));
  const add = () => {
    let i = Object.keys(cases).length + 1;
    while (`case-${i}` in cases) i += 1;
    setCases((c) => ({ ...c, [`case-${i}`]: {} }));
    setSelected(`case-${i}`);
  };
  const duplicate = () => {
    if (!(selected in cases)) return;
    let copy = `${selected}-copy`;
    for (let i = 2; copy in cases; i += 1) copy = `${selected}-copy-${i}`;
    setCases((c) => ({ ...c, [copy]: structuredClone(c[selected]) }));
    setSelected(copy);
  };
  const remove = () => {
    const rest = Object.keys(cases).filter((n) => n !== selected);
    setCases((c) => Object.fromEntries(Object.entries(c).filter(([n]) => n !== selected)));
    if (active === selected) setActive('');
    setSelected(rest[0] ?? '');
  };
  const rename = (from: string, to: string) => {
    const n = to.trim();
    if (n === '' || n === from || n in cases) return;
    setCases((c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k === from ? n : k, v])));
    if (active === from) setActive(n);
    setSelected(n);
  };

  async function save() {
    setBusy(true);
    setFailure(null);
    const answer = await uploadScenario(updated);
    setBusy(false);
    if ('failure' in answer) return setFailure(answer.failure);
    setTyped(version);
    setSaved(answer.saved);
    reload();
  }

  if (!schema) {
    return (
      <p className="text-base-content/70">
        {catalog ? 'This Mixer has no sim_load gear, so there is no test case to edit.' : 'Loading what the gear accepts.'}
      </p>
    );
  }

  const names = Object.keys(cases);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="flex flex-col gap-2 rounded-box bg-base-100 p-3 shadow-sm lg:w-64">
          <h2 className="text-sm font-semibold">Test cases</h2>
          {names.length === 0 ? <p className="text-xs text-base-content/60">None yet.</p> : null}
          <ul className="flex flex-col gap-1">
            {names.map((n) => (
              <li key={n}>
                <button type="button" className={`btn btn-sm w-full justify-between ${n === selected ? 'btn-active' : 'btn-ghost'}`} aria-pressed={n === selected} onClick={() => setSelected(n)}>
                  <span className="truncate font-mono">{n}</span>
                  <span className="flex gap-1">
                    {n === active ? <span className="badge badge-success badge-xs">default</span> : null}
                    {issuesByCase[n]?.length ? <span className="badge badge-error badge-xs" aria-label={`${issuesByCase[n].length} problems`}>{issuesByCase[n].length}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-1">
            <button type="button" className="btn btn-outline btn-xs" onClick={add}>
              Add
            </button>
            <button type="button" className="btn btn-outline btn-xs" disabled={!(selected in cases)} onClick={duplicate}>
              Duplicate
            </button>
            <button type="button" className="btn btn-outline btn-error btn-xs" disabled={!(selected in cases)} onClick={remove}>
              Remove
            </button>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3 rounded-box bg-base-100 p-4 shadow-sm">
          {selected in cases ? (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-sm">
                  Name
                  <input
                    key={selected}
                    aria-label="Name of the test case"
                    className="input input-bordered input-sm font-mono"
                    defaultValue={selected}
                    onBlur={(e) => {
                      // A name that another case has, or none, is not taken.
                      const to = e.target.value.trim();
                      if (to === '' || (to !== selected && to in cases)) e.target.value = selected;
                      else rename(selected, to);
                    }}
                  />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="checkbox checkbox-sm" checked={active === selected} onChange={(e) => setActive(e.target.checked ? selected : '')} />
                  Default test case
                </label>
              </div>
              <SchemaForm schema={schema} value={cases[selected]} onChange={(v) => setCase(selected, v)} issues={issuesByCase[selected] ?? []} label={selected} />
            </>
          ) : (
            <p className="text-base-content/70">Add a test case, or pick one.</p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-box bg-base-100 p-4 shadow-sm">
        <h2 className="text-sm font-semibold">Save</h2>
        <p className="text-sm text-base-content/70">
          A version is never changed: saving files a new one beside {tag}. Only the lines you changed differ.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            New version
            <input aria-label="New version" className="input input-bordered input-sm font-mono" value={version} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <button type="button" className="btn btn-sm btn-outline" disabled={!changed} onClick={() => setReview((r) => !r)}>
            {review ? 'Hide changes' : 'Review changes'}
          </button>
          <button type="button" className="btn btn-sm btn-primary" disabled={!dirty || invalid || !checked || version.trim() === '' || taken || busy} onClick={() => void save()}>
            Save as new version
          </button>
          {!changed ? <span className="text-sm text-base-content/60">Nothing has changed.</span> : null}
        </div>
        {taken ? <p className="text-sm text-error">The version {newTag} exists. Choose another.</p> : null}
        {invalid ? <p className="text-sm text-error">Some test cases have problems. They are marked on the list.</p> : null}
        {failure ? <ErrorBanner message={failure} /> : null}
        {dirty && !invalid && !taken ? <IssueList validation={validation} /> : null}
        {saved && isSaved ? <SavedNotice saved={saved} /> : null}
        {review && changed ? <DiffView before={text} after={updated} label={`Changes from ${tag}`} /> : null}
      </div>
    </div>
  );
}

export function TestCaseEditor() {
  const { name = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { state } = useScenarios();
  const versions = useMemo(() => (state.status === 'ready' ? state.value.filter((v) => v.name === name) : []), [state, name]);
  const wanted = params.get('v');
  const shown = versions.find((v) => v.tag === wanted) ?? versions.find((v) => v.active) ?? versions[0];
  const text = useScenarioText(name, shown?.tag);

  const doc = useMemo(() => (text.status === 'ready' ? parseScenario(text.value) : null), [text]);
  const gears = useMemo(() => (doc ? loadGears(doc) : []), [doc]);
  const gearParam = params.get('gear');
  const gear = gears.find((g) => g.name === gearParam) ?? gears[0];
  const stuck = doc ? problems(doc) : [];

  // Changes that are not saved are not thrown away without asking.
  const guard = useLeaveGuard();

  const choose = (patch: Record<string, string>) => {
    if (!guard.mayLeave()) return;
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) next.set(k, v);
    setParams(next, { replace: true });
  };

  return (
    <section className="flex flex-col gap-3">
      <Crumbs
        crumbs={[
          { to: '/scenarios', label: 'Scenarios' },
          { to: `/scenarios/${encodeURIComponent(name)}${shown ? `?v=${encodeURIComponent(shown.tag ?? '')}` : ''}`, label: name },
        ]}
      />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">Test cases of {name}</h1>
        {versions.length > 0 && shown ? (
          <label className="flex items-center gap-2 whitespace-nowrap text-sm">
            Based on
            <select className="select select-bordered select-sm font-mono" value={shown.tag} onChange={(e) => choose({ v: e.target.value })}>
              {versions.map((v) => (
                <option key={v.tag} value={v.tag}>
                  {v.tag}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {gears.length > 1 ? (
          <label className="flex items-center gap-2 text-sm">
            Gear
            <select className="select select-bordered select-sm" value={gear?.name} onChange={(e) => choose({ gear: e.target.value })}>
              {gears.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name}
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
      {stuck.length > 0 ? <ErrorBanner message={`This version cannot be edited here: ${stuck[0]}`} /> : null}
      {doc && stuck.length === 0 && gears.length === 0 ? <p className="text-base-content/70">This version has no sim_load gear, so it has no test cases.</p> : null}
      {shown && text.status === 'ready' && stuck.length === 0 && gear ? (
        <Editor key={`${name}:${shown.tag}:${gear.index}`} name={name} tag={shown.tag ?? ''} text={text.value} gear={gear.index} onDirty={guard.setDirty} />
      ) : null}
    </section>
  );
}

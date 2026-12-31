import { useCallback, useState } from 'react';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { ErrorBanner } from '../components/ErrorBanner';
import { Page, PageHeader } from '../components/Page';
import { When } from '../components/time';
import { answered, useFetched } from '../components/useFetched';

type Control = components['schemas']['calm.Control'];
type Evaluation = components['schemas']['calm.Evaluation'];
type Check = components['schemas']['calm.Finding'];

// The controls of the Mixer are part of the CALM document of the active
// scenario, which is not a read of the audit trail. The evaluation is one: it
// verifies the chain and is recorded, so it runs when asked.
async function readControls() {
  const answer = answered(await api.GET('/topology/calm'), [404]);
  if (!('value' in answer)) return answer;
  return { value: answer.value.nodes?.find((n) => n.controls && Object.keys(n.controls).length > 0)?.controls ?? {} };
}

type Result = { label: string; tone: string };

// CALM has no status for a control that is met in part. It says not-met, and
// the checks that passed tell the two apart.
export function resultOf(operator: boolean, ev?: Evaluation): Result {
  if (operator) return { label: 'Operator', tone: 'badge-ghost' };
  switch (ev?.data?.status) {
    case 'met':
      return { label: 'Met', tone: 'badge-success' };
    case 'not-applicable':
      return { label: 'Not in scope', tone: 'badge-ghost' };
    case 'not-met':
      return ev.data.passed?.length ? { label: 'Met in part', tone: 'badge-warning' } : { label: 'Not met', tone: 'badge-error' };
    default:
      return { label: 'Not evaluated', tone: 'badge-ghost' };
  }
}

function save(evaluations: Evaluation[]) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(evaluations, null, 2) + '\n'], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `control-evaluations-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ControlsPage shows what the audit trail does for the controls of the FINOS
// Common Cloud Controls, and evaluates them.
export function ControlsPage() {
  const { state } = useFetched('controls', readControls);
  const [busy, setBusy] = useState(false);
  const [evaluations, setEvaluations] = useState<Evaluation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const evaluate = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const { data, error: refused, response } = await api.POST('/records/controls');
      if (data) setEvaluations(data.evaluations ?? []);
      else setError(describeError(refused, `The Mixer answered ${response.status}.`));
    } catch {
      setError('The Mixer cannot be reached.');
    }
    setBusy(false);
  }, []);

  const controls = state.status === 'ready' ? Object.entries(state.value) : [];
  const at = evaluations?.[0]?.data?.['evaluated-at'];
  return (
    <Page>
      <PageHeader
        title="Controls"
        crumbs={[{ to: '/audit', label: 'Audit' }]}
        description="What the audit trail does for the FINOS Common Cloud Controls. An evaluation verifies the chain, and is recorded in the trail."
        actions={
          <>
            <button type="button" className="btn btn-sm btn-outline" disabled={!evaluations} title="Download the evaluations as CALM decorators" onClick={() => evaluations && save(evaluations)}>
              Download
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy || controls.length === 0} onClick={() => void evaluate()}>
              Evaluate
            </button>
          </>
        }
      />
      {error ? <ErrorBanner message={error} /> : null}
      {at ? (
        <p role="status" className="text-sm text-base-content/70">
          Evaluated <When at={at} />
        </p>
      ) : null}
      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the controls" /> : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}
      {state.status === 'none' ? <p className="text-sm text-base-content/70">No scenario is active, so there is no architecture to show controls for.</p> : null}
      {state.status === 'ready' && controls.length === 0 ? (
        <p className="text-sm text-base-content/70">The audit trail is off on this Mixer, so it has no controls. It is turned on with record.enabled in its configuration.</p>
      ) : null}
      {controls.length > 0 ? (
        <ul aria-label="Controls" className="divide-y divide-base-300 border-y border-base-300 text-sm">
          {controls.map(([key, control]) => (
            <Row key={key} control={control} evaluation={evaluations?.find((e) => e.data?.control?.['unique-id'] === key)} />
          ))}
        </ul>
      ) : null}
    </Page>
  );
}

function Row({ control, evaluation }: { control: Control; evaluation?: Evaluation }) {
  const config = control.requirements?.[0]?.config;
  const result = resultOf(config?.responsibility === 'operator', evaluation);
  return (
    <li className="grid gap-x-4 gap-y-2 py-3 @3xl:grid-cols-[16rem_7rem_minmax(0,1fr)]">
      <div>
        <a className="link link-hover font-mono" href={config?.url} target="_blank" rel="noreferrer">
          {config?.['control-id']}
        </a>
        <span className="block text-base-content/70">{config?.name}</span>
      </div>
      <div>
        <span className={`badge badge-sm whitespace-nowrap ${result.tone}`}>{result.label}</span>
      </div>
      <div>
        <p>{config?.description}</p>
        <Checks label="Missing" checks={evaluation?.data?.findings} />
        <Checks label="Holds" checks={evaluation?.data?.passed} />
      </div>
    </li>
  );
}

function Checks({ label, checks }: { label: string; checks?: Check[] }) {
  if (!checks?.length) return null;
  return (
    <div className="mt-2">
      <span className="text-xs text-base-content/60">{label}</span>
      <ul className="list-disc pl-5">
        {checks.map((c) => (
          <li key={c.check}>
            {c.description}
            {c.cause ? <span className="text-base-content/70">: {c.cause}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

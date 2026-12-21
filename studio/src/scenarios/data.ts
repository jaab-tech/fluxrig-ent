import { useCallback, useEffect, useState } from 'react';

import { api, describeError } from '../api/client';
import { dateTime } from '../components/time';
import type { components } from '../api/schema';
import { SCENARIO_ACTIVATED, SCENARIO_SAVED } from '../events';
import type { Loaded } from '../topology/data';

export type ScenarioVersion = components['schemas']['api.ScenarioSummary'];

// useScenarios lists the versions of every scenario in the content store. A
// store that holds no scenarios answers 501, which is a state to say, and not
// an error to retry.
export function useScenarios(): { state: Loaded<ScenarioVersion[]>; reload: () => void } {
  const [state, setState] = useState<Loaded<ScenarioVersion[]>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void api
      .GET('/scenarios')
      .then(({ data, response, error }) => {
        if (cancelled) return;
        if (data) setState({ status: 'ready', value: data });
        else if (response.status === 501) setState({ status: 'none' });
        else setState({ status: 'failed', message: describeError(error, `The Mixer answered ${response.status}.`) });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'failed', message: 'The Mixer cannot be reached.' });
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // A version saved or activated elsewhere in Studio changes the list.
  useEffect(() => {
    window.addEventListener(SCENARIO_SAVED, reload);
    window.addEventListener(SCENARIO_ACTIVATED, reload);
    return () => {
      window.removeEventListener(SCENARIO_SAVED, reload);
      window.removeEventListener(SCENARIO_ACTIVATED, reload);
    };
  }, [reload]);
  return { state, reload };
}

// useScenarioText reads the document of one version, byte for byte as it was
// uploaded. A tag of undefined reads nothing.
export function useScenarioText(name: string, tag: string | undefined): Loaded<string> {
  const [state, setState] = useState<{ key: string; value: Loaded<string> }>({ key: '', value: { status: 'loading' } });
  const key = tag ? `${name}:${tag}` : '';
  useEffect(() => {
    if (!tag) return;
    let cancelled = false;
    void api
      .GET('/scenarios/{name}/{tag}', { params: { path: { name, tag } }, parseAs: 'text' })
      .then(({ data, response, error }) => {
        if (cancelled) return;
        setState({
          key,
          value:
            typeof data === 'string' && response.ok
              ? { status: 'ready', value: data }
              : { status: 'failed', message: describeError(error, `The Mixer answered ${response.status}.`) },
        });
      })
      .catch(() => {
        if (!cancelled) setState({ key, value: { status: 'failed', message: 'The Mixer cannot be reached.' } });
      });
    return () => {
      cancelled = true;
    };
  }, [name, tag, key]);
  // Until the answer for this version arrives, there is none: not the last one's.
  return key && state.key === key ? state.value : { status: 'loading' };
}

export const shortHash = (hash?: string) => (hash ? hash.slice(0, 12) : '');

export const filed = (iso?: string): string => dateTime(iso);

// groupByName gathers the versions of each scenario, newest first as the Mixer
// lists them, and orders the scenarios by name.
export function groupByName(list: ScenarioVersion[]): Array<{ name: string; versions: ScenarioVersion[] }> {
  const by = new Map<string, ScenarioVersion[]>();
  for (const v of list) {
    const name = v.name ?? '';
    by.set(name, [...(by.get(name) ?? []), v]);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, versions]) => ({ name, versions }));
}

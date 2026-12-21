import { useCallback, useEffect, useState } from 'react';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { SPEC_SAVED } from '../events';
import type { Check } from '../scenarios/validation';
import { parseScenario, problems, withScalarAt } from '../scenarios/yamlDoc';
import type { Loaded } from '../topology/data';

export type SpecVersion = components['schemas']['api.SpecSummary'];
type Result = components['schemas']['api.SpecValidation'];

const reached = 'The Mixer cannot be reached.';

// useSpecs lists the versions of every spec in the store, newest first for each
// name. A spec saved elsewhere in Studio reads the list again.
export function useSpecs(): { state: Loaded<SpecVersion[]>; reload: () => void } {
  const [state, setState] = useState<Loaded<SpecVersion[]>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void api
      .GET('/specs')
      .then(({ data, response, error }) => {
        if (cancelled) return;
        if (data) setState({ status: 'ready', value: data });
        else setState({ status: 'failed', message: describeError(error, `The Mixer answered ${response.status}.`) });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'failed', message: reached });
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    window.addEventListener(SPEC_SAVED, reload);
    return () => window.removeEventListener(SPEC_SAVED, reload);
  }, [reload]);
  return { state, reload };
}

// versionsOf gives the versions of one spec, highest first. The store lists
// all the specs in one list.
export function versionsOf(list: SpecVersion[], name: string): SpecVersion[] {
  return list.filter((v) => v.name === name).sort((a, b) => compareTags(b.tag ?? '', a.tag ?? ''));
}

// compareTags orders two version tags by their numbers, v1.10.0 after v1.9.0.
export function compareTags(a: string, b: string): number {
  const parts = (t: string) => t.replace(/^v/, '').split(/[.-]/);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '';
    const y = pb[i] ?? '';
    const nx = Number(x);
    const ny = Number(y);
    const d = x !== '' && y !== '' && !Number.isNaN(nx) && !Number.isNaN(ny) ? nx - ny : x.localeCompare(y);
    if (d !== 0) return d;
  }
  return 0;
}

// groupSpecs gathers the versions of each spec, highest first, and orders the
// specs by name.
export function groupSpecs(list: SpecVersion[]): Array<{ name: string; versions: SpecVersion[] }> {
  const names = [...new Set(list.map((v) => v.name ?? ''))].sort((a, b) => a.localeCompare(b));
  return names.map((name) => ({ name, versions: versionsOf(list, name) }));
}

// useSpecText reads the document of one version, byte for byte as it was
// uploaded. A tag of undefined reads nothing.
export function useSpecText(name: string, tag: string | undefined): Loaded<string> {
  const [state, setState] = useState<{ key: string; value: Loaded<string> }>({ key: '', value: { status: 'loading' } });
  const key = tag ? `${name}:${tag}` : '';
  useEffect(() => {
    if (!tag) return;
    let cancelled = false;
    void api
      .GET('/specs/{name}/{tag}', { params: { path: { name, tag } }, parseAs: 'text' })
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
        if (!cancelled) setState({ key, value: { status: 'failed', message: reached } });
      });
    return () => {
      cancelled = true;
    };
  }, [name, tag, key]);
  return key && state.key === key ? state.value : { status: 'loading' };
}

// specHeader reads what a spec document declares: its id (or its name when it
// has no id) and its version. A document with no spec header is lookup data,
// which declares neither: the store files it by the name and tag it is given.
export function specHeader(text: string): { id: string; version: string; data: boolean } {
  const doc = parseScenario(text);
  if (problems(doc).length > 0) return { id: '', version: '', data: false };
  const spec = doc.get('spec');
  if (spec === undefined || spec === null) return { id: '', version: '', data: true };
  const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  return { id: str(doc.getIn(['spec', 'id'])) || str(doc.getIn(['spec', 'name'])), version: str(doc.getIn(['spec', 'version'])), data: false };
}

// specWithVersion puts a version in spec.version, replacing that scalar and
// nothing else. The tag of the store is the version with a v before it.
export function specWithVersion(text: string, next: string): string {
  return withScalarAt(text, ['spec', 'version'], next.trim().replace(/^v/, ''));
}

// The name and tag that lookup data is filed under: it declares neither.
export type FileAs = { name: string; tag: string } | null;

const query = (as: FileAs) => (as ? { name: as.name, tag: as.tag } : {});

// specCheck asks the Mixer to check a spec document with the rules of the
// upload. Lookup data is checked under the name and tag it would be filed as.
export function specCheck(as: FileAs): Check {
  return async (text) => {
    try {
      const { data, response } = await api.POST('/specs/validate', {
        params: { query: query(as) },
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
      return { status: 'failed', message: reached };
    }
  };
}

export type SavedSpec = { name: string; tag: string; urn: string; hash: string; kind: string; text: string };

// uploadSpec files a document in the store. It answers with what was filed, or
// with why it was not.
export async function uploadSpec(text: string, as: FileAs): Promise<{ saved: SavedSpec } | { failure: string }> {
  try {
    const { data, error, response } = await api.POST('/specs', {
      params: { query: query(as) },
      body: text,
      bodySerializer: (b) => b as string,
      headers: { 'Content-Type': 'application/yaml' },
    });
    if (data) {
      window.dispatchEvent(new Event(SPEC_SAVED));
      return { saved: { name: data.name ?? '', tag: data.tag ?? '', urn: data.urn ?? '', hash: data.hash ?? '', kind: data.kind ?? '', text } };
    }
    if (response.status === 409) return { failure: 'This version already names other content. Choose another version.' };
    return { failure: describeError(error, `The Mixer refused the upload (${response.status}).`) };
  } catch {
    return { failure: reached };
  }
}

export const specPath = (name: string, tag?: string) => `/specs/${encodeURIComponent(name)}${tag ? `?v=${encodeURIComponent(tag)}` : ''}`;

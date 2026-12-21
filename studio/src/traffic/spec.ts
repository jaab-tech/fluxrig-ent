import { useEffect, useState } from 'react';

// What a spec says about its messages and fields, as Studio's traffic
// route serves it: the same source as the protocol reference.

export type ValueSemantic = { code: string; name?: string; meaning?: string; category?: string };
export type ValueSet = { name?: string; closed: boolean; values: ValueSemantic[] };

export type MessageField = { de: number; name?: string; usage?: string; when?: string; response_value?: string };
export type MessageSemantics = {
  name?: string;
  meaning?: string;
  flow?: string;
  pairs_with?: string;
  transitions?: string[];
  pairing?: string;
  fields?: MessageField[];
};

export type Rule = { mtis: string[]; usage?: string; when?: string; response_value?: string; note?: string; values?: ValueSet };
export type Part = { key: string; name?: string; alias?: string; meaning?: string; digits?: string; values?: ValueSet };

export type FieldSemantics = {
  de: number;
  name?: string;
  alias?: string;
  meaning?: string;
  note?: string;
  format?: string;
  layout?: string;
  sensitivity?: string;
  facts?: Array<[string, string]>;
  wire?: Array<[string, string]>;
  values?: ValueSet;
  rules?: Rule[];
  parts_layout?: string;
  parts?: Part[];
};

export type SpecSemantics = {
  id: string;
  name?: string;
  version: string;
  hash: string;
  correlate_on?: string[];
  messages: Record<string, MessageSemantics>;
  fields: Record<string, FieldSemantics>;
};

const SPEC_URL = '/studio/api/traffic/spec/';

// One request for each spec, shared by every view of it. A spec the store does
// not have resolves to null.
const cache = new Map<string, Promise<SpecSemantics | null>>();

export function loadSpec(hash: string): Promise<SpecSemantics | null> {
  let p = cache.get(hash);
  if (!p) {
    p = fetch(SPEC_URL + encodeURIComponent(hash), { credentials: 'same-origin' })
      .then((r) => (r.ok ? (r.json() as Promise<SpecSemantics>) : null))
      .catch(() => {
        cache.delete(hash);
        return null;
      });
    cache.set(hash, p);
  }
  return p;
}

export function resetSpecCache(): void {
  cache.clear();
}

// useSpec gives the semantics of the spec of a record: undefined while asked,
// null when the store does not have it.
export function useSpec(hash: string | undefined): SpecSemantics | null | undefined {
  const [spec, setSpec] = useState<{ hash: string; spec: SpecSemantics | null } | undefined>();
  useEffect(() => {
    if (!hash) return;
    let cancelled = false;
    void loadSpec(hash).then((s) => {
      if (!cancelled) setSpec({ hash, spec: s });
    });
    return () => {
      cancelled = true;
    };
  }, [hash]);
  if (!hash) return null;
  return spec?.hash === hash ? spec.spec : undefined;
}

// ruleFor is the rule of a field that covers one MTI.
export function ruleFor(f: FieldSemantics | undefined, mti: string | undefined): Rule | undefined {
  if (!f || !mti) return undefined;
  return f.rules?.find((r) => r.mtis.includes(mti));
}

// valuesFor is the value set that applies to a field, or to one of its parts, in
// one message: the message's own set first, then the field's.
export function valuesFor(f: FieldSemantics | undefined, mti: string | undefined, sub?: string): ValueSet | undefined {
  if (!f) return undefined;
  if (sub) return f.parts?.find((p) => p.key === sub)?.values;
  return ruleFor(f, mti)?.values ?? f.values;
}

// outsideClosedSet says whether a value breaks a closed set.
export function outsideClosedSet(set: ValueSet | undefined, value: string, masked?: boolean): boolean {
  if (!set || !set.closed || masked) return false;
  return !set.values.some((v) => v.code === value);
}

// A positional part of a field: where it sits, from 1, both ends included.
export type PartSpan = { key: string; name?: string; alias?: string; from: number; to: number };

// partSpans gives where each part of a positional field sits, from the digits
// the spec gives each part ("1", "2–6"). It gives nothing for a field that is
// not positional, or when a part has no position.
export function partSpans(fs: FieldSemantics | undefined): PartSpan[] {
  if (!fs?.parts?.length || (fs.parts_layout ?? '') !== 'positional') return [];
  const out: PartSpan[] = [];
  for (const p of fs.parts) {
    const m = /^\s*(\d+)\s*(?:[–-]\s*(\d+))?/.exec(p.digits ?? '');
    if (!m) return [];
    const from = Number(m[1]);
    out.push({ key: p.key, name: p.name, alias: p.alias, from, to: m[2] ? Number(m[2]) : from });
  }
  return out;
}

// positionText says where a part sits, as a reader writes it.
export function positionText(span: PartSpan): string {
  return span.from === span.to ? `position ${span.from}` : `positions ${span.from}–${span.to}`;
}

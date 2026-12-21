import { Document, isMap, isNode, isScalar, isSeq, parseDocument, type Pair, type Scalar, stringify, YAMLMap } from 'yaml';

// A scenario is edited as a YAML document, not as an object: what the operator
// did not touch (comments, order, quoting, blank lines) is written back as it
// was, so the new version differs from the old one by what was changed.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type LoadGear = { index: number; name: string };

export function parseScenario(text: string): Document {
  return parseDocument(text, { keepSourceTokens: false });
}

// problems lists what stops a document being edited: it does not parse, or it
// is not a mapping.
export function problems(doc: Document): string[] {
  const out = doc.errors.map((e) => e.message.split('\n')[0]);
  if (out.length === 0 && !isMap(doc.contents)) out.push('The document is not a mapping.');
  return out;
}

// sim_load is the gear that holds test cases. Others are left as they are.
export function loadGears(doc: Document, type = 'sim_load'): LoadGear[] {
  const gears = doc.get('gears');
  if (!isSeq(gears)) return [];
  const out: LoadGear[] = [];
  gears.items.forEach((item, index) => {
    if (isMap(item) && item.get('type') === type) out.push({ index, name: String(item.get('name') ?? `gear ${index + 1}`) });
  });
  return out;
}

const configPath = (gear: number) => ['gears', gear, 'config'];

export function getTestCases(doc: Document, gear: number): Record<string, Json> {
  const v = doc.getIn([...configPath(gear), 'test_cases']);
  const js = v && typeof v === 'object' && 'toJSON' in v ? (v as { toJSON: () => unknown }).toJSON() : v;
  return js && typeof js === 'object' && !Array.isArray(js) ? (js as Record<string, Json>) : {};
}

export function getActiveTestCase(doc: Document, gear: number): string {
  const v = doc.getIn([...configPath(gear), 'active_test_case']);
  return typeof v === 'string' ? v : '';
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

type Path = Array<string | number>;

// sync makes the node at path say newValue in the document, touching as little
// as it can: a scalar that changed is updated in place (its comment stays), a
// key that is new is added, a key that is gone is removed, and what is equal is
// not touched. A list of another length is replaced whole. It is the fallback
// when the text cannot be patched.
function sync(doc: Document, path: Path, oldValue: unknown, newValue: unknown): void {
  if (equal(oldValue, newValue)) return;
  if (isObject(oldValue) && isObject(newValue)) {
    for (const key of Object.keys(oldValue)) {
      if (!(key in newValue)) doc.deleteIn([...path, key]);
    }
    for (const key of Object.keys(newValue)) {
      if (key in oldValue) sync(doc, [...path, key], oldValue[key], newValue[key]);
      else doc.setIn([...path, key], newValue[key]);
    }
    return;
  }
  if (Array.isArray(oldValue) && Array.isArray(newValue) && oldValue.length === newValue.length) {
    newValue.forEach((v, i) => sync(doc, [...path, i], oldValue[i], v));
    return;
  }
  doc.setIn(path, newValue);
}

export function version(doc: Document): string {
  const v = doc.getIn(['meta', 'version']);
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

// nextVersion proposes the version after this one: the patch number goes up.
// A version that is not major.minor.patch gets nothing proposed.
export function nextVersion(current: string): string {
  const m = /^(v?)(\d+)\.(\d+)\.(\d+)(.*)$/.exec(current.trim());
  if (!m) return '';
  return `${m[1]}${m[2]}.${m[3]}.${Number(m[4]) + 1}${m[5]}`;
}

// ---- Patching the text --------------------------------------------------
//
// Re-writing a whole document with the YAML library normalises it: the spacing
// before a trailing comment, where a comment sits on a key. The new version of
// a scenario would then differ from the old one in lines nobody touched, and
// its hash would hide what was changed. So the text is patched where it
// changed: a scalar that changed is replaced in place, a test case that was
// added or removed is added or removed as lines, and only a test case whose
// shape changed is written again. What nobody touched is byte for byte the
// same.

type Edit = { from: number; to: number; insert: string };

class NeedsFallback extends Error {}

const lineStart = (text: string, offset: number) => text.lastIndexOf('\n', offset - 1) + 1;

// The offset of the line after the one that ends at offset. The end of a block
// node is often the start of the next line already.
function lineEnd(text: string, offset: number): number {
  if (offset > 0 && text[offset - 1] === '\n') return offset;
  const i = text.indexOf('\n', offset);
  return i < 0 ? text.length : i + 1;
}

function scalarText(node: Scalar, value: unknown): string {
  if (typeof value === 'string') {
    if (node.type === 'QUOTE_DOUBLE') return JSON.stringify(value);
    if (node.type === 'QUOTE_SINGLE') return `'${value.replace(/'/g, "''")}'`;
    // A plain scalar may need quotes for the new text (a colon, a leading star).
    return stringify(value).trimEnd();
  }
  return String(value);
}

// edits for a value that is a scalar leaf of the same shape in both versions.
function leafEdits(doc: Document, path: Path, oldValue: unknown, newValue: unknown, out: Edit[]): void {
  if (equal(oldValue, newValue)) return;
  if (isObject(oldValue) && isObject(newValue)) {
    const keys = Object.keys(oldValue);
    if (keys.length !== Object.keys(newValue).length || keys.some((k) => !(k in newValue))) throw new NeedsFallback();
    for (const k of keys) leafEdits(doc, [...path, k], oldValue[k], newValue[k], out);
    return;
  }
  if (Array.isArray(oldValue) && Array.isArray(newValue)) {
    if (oldValue.length !== newValue.length) throw new NeedsFallback();
    newValue.forEach((v, i) => leafEdits(doc, [...path, i], oldValue[i], v, out));
    return;
  }
  const node = doc.getIn(path, true);
  const plain = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
  if (!isScalar(node) || !node.range || !plain(newValue) || newValue === null) throw new NeedsFallback();
  // A multi-line or block scalar is not patched in place.
  if (node.type === 'BLOCK_FOLDED' || node.type === 'BLOCK_LITERAL' || (typeof newValue === 'string' && newValue.includes('\n'))) throw new NeedsFallback();
  out.push({ from: node.range[0], to: node.range[1], insert: scalarText(node, newValue) });
}

// pairText writes one entry of a block map, with its comments, at an indent.
function pairText(pair: Pair, indent: number): string {
  const holder = new Document(new YAMLMap());
  (holder.contents as YAMLMap).items.push(pair);
  const pad = ' '.repeat(indent);
  return holder
    .toString()
    .trimEnd()
    .split('\n')
    .map((l) => (l === '' ? l : pad + l))
    .join('\n')
    .concat('\n');
}

export type Edits = {
  gear: number;
  testCases: Record<string, Json>;
  active: string;
  version?: string;
};

// applyEdits returns the text of the scenario with the edits made.
export function applyEdits(text: string, e: Edits): string {
  const doc = parseScenario(text);
  const base = ['gears', e.gear, 'config'];
  const before = getTestCases(doc, e.gear);
  const edits: Edit[] = [];
  try {
    const tc = doc.getIn([...base, 'test_cases'], true);
    const names = Object.keys(before);
    const added = Object.keys(e.testCases).filter((n) => !(n in before));
    const changesCases = names.some((n) => !(n in e.testCases) || !equal(before[n], e.testCases[n])) || added.length > 0;
    if (changesCases) {
      // With no case left the key would read as null, so the library writes it.
      if (!isMap(tc) || tc.flow || tc.items.length === 0 || !tc.range || Object.keys(e.testCases).length === 0) throw new NeedsFallback();
      const first = tc.items[0];
      if (!isScalar(first.key) || !first.key.range) throw new NeedsFallback();
      const indent = first.key.range[0] - lineStart(text, first.key.range[0]);
      let last = 0;
      for (const item of tc.items) {
        const key = isScalar(item.key) ? String(item.key.value) : null;
        const end = item.value && isNode(item.value) && item.value.range ? item.value.range[1] : null;
        const start = isScalar(item.key) && item.key.range ? item.key.range[0] : null;
        if (key === null || end === null || start === null) throw new NeedsFallback();
        last = Math.max(last, lineEnd(text, end));
        const from = lineStart(text, start);
        const to = lineEnd(text, end);
        if (!(key in e.testCases)) {
          edits.push({ from, to, insert: '' });
        } else if (!equal(before[key], e.testCases[key])) {
          const part: Edit[] = [];
          try {
            leafEdits(doc, [...base, 'test_cases', key], before[key], e.testCases[key], part);
            edits.push(...part);
          } catch (err) {
            if (!(err instanceof NeedsFallback)) throw err;
            // The shape of this case changed: write this case again.
            sync(doc, [...base, 'test_cases', key], before[key], e.testCases[key]);
            // The lines above the key are not replaced, so their comment is not written again.
            if (isNode(item.key)) {
              item.key.commentBefore = undefined;
              item.key.spaceBefore = false;
            }
            edits.push({ from, to, insert: pairText(item, indent) });
          }
        }
      }
      if (added.length > 0) {
        const lines = added.map((n) => pairText(doc.createPair(n, e.testCases[n]), indent)).join('');
        edits.push({ from: last, to: last, insert: text.endsWith('\n') || last < text.length ? lines : `\n${lines}` });
      }
    }
    const was = getActiveTestCase(doc, e.gear);
    if (e.active !== was) {
      const node = doc.getIn([...base, 'active_test_case'], true);
      if (isScalar(node) && node.range && e.active !== '') edits.push({ from: node.range[0], to: node.range[1], insert: scalarText(node, e.active) });
      else throw new NeedsFallback();
    }
    if (e.version !== undefined && e.version !== version(doc)) {
      const node = doc.getIn(['meta', 'version'], true);
      if (!isScalar(node) || !node.range) throw new NeedsFallback();
      edits.push({ from: node.range[0], to: node.range[1], insert: scalarText(node, e.version) });
    }
  } catch (err) {
    if (!(err instanceof NeedsFallback)) throw err;
    return fallback(text, e);
  }
  // From the end, so that an offset is still true when its turn comes.
  return edits
    .sort((a, b) => b.from - a.from || b.to - a.to)
    .reduce((t, ed) => t.slice(0, ed.from) + ed.insert + t.slice(ed.to), text);
}

// fallback writes the whole document with the library: comments are kept, but
// the spacing is normalised. It is used only when the text cannot be patched,
// such as a test_cases written in flow style or not there at all.
function fallback(text: string, e: Edits): string {
  const doc = parseScenario(text);
  const base = ['gears', e.gear, 'config'];
  if (doc.getIn([...base, 'test_cases']) === undefined) doc.setIn([...base, 'test_cases'], e.testCases);
  else sync(doc, [...base, 'test_cases'], getTestCases(doc, e.gear), e.testCases);
  if (e.active !== getActiveTestCase(doc, e.gear)) {
    if (e.active === '') doc.deleteIn([...base, 'active_test_case']);
    else doc.setIn([...base, 'active_test_case'], e.active);
  }
  if (e.version !== undefined) doc.setIn(['meta', 'version'], e.version);
  return String(doc);
}

export const tagOf = (v: string) => (v.trim() === '' ? '' : `v${v.trim().replace(/^v/, '')}`);

// freeVersion proposes the next patch number that none of these tags has.
export function freeVersion(current: string, tags: Array<string | undefined>): string {
  const taken = new Set(tags);
  let next = nextVersion(current);
  while (next !== '' && taken.has(tagOf(next))) next = nextVersion(next);
  return next;
}

// header reads the name and version the document declares, when it parses.
export function header(text: string): { name: string; version: string } {
  const doc = parseScenario(text);
  if (problems(doc).length > 0) return { name: '', version: '' };
  const name = doc.getIn(['meta', 'name']);
  return { name: typeof name === 'string' ? name : '', version: version(doc) };
}

// withVersion puts a version in meta.version, replacing that scalar and nothing
// else. A document that does not parse, or has no meta.version, is returned as
// it is: the line numbers of what is checked then stay those of the editor.
export function withVersion(text: string, next: string): string {
  return withScalarAt(text, ['meta', 'version'], next);
}

// withScalarAt puts a value in the scalar at path, replacing that scalar and
// nothing else, with the quoting it had. A document that does not parse, or has
// no scalar there, is returned as it is.
export function withScalarAt(text: string, path: string[], next: string): string {
  const doc = parseScenario(text);
  if (problems(doc).length > 0 || next.trim() === '') return text;
  const node = doc.getIn(path, true);
  if (!isScalar(node) || !node.range || String(node.value) === next.trim()) return text;
  return text.slice(0, node.range[0]) + scalarText(node, next.trim()) + text.slice(node.range[1]);
}

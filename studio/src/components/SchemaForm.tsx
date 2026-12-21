import { useState } from 'react';

import { blank, join, type Issue, type Schema } from '../scenarios/schema';

// A form built from a JSON Schema. Values are plain data: a field the operator
// leaves empty is not in the result, and a field the schema does not know is
// kept as it is, so a save never drops what the form could not show.

type Props = {
  schema: Schema;
  value: unknown;
  onChange: (next: unknown) => void;
  issues: Issue[];
  path?: string;
  label?: string;
  required?: boolean;
};

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function Field({ label, required, description, issues, path, children }: { label: string; required?: boolean; description?: string; issues: Issue[]; path: string; children: React.ReactNode }) {
  const mine = issues.filter((i) => i.path === path);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-1">
        <span className="text-sm">
          <span className="font-medium">{label}</span>
          {required ? <span className="text-error" aria-label="required"> *</span> : null}
        </span>
        {children}
      </label>
      {description ? <span className="text-xs text-base-content/60">{description}</span> : null}
      {mine.map((i) => (
        <span key={i.message} role="alert" className="text-xs text-error">
          {i.message}
        </span>
      ))}
    </div>
  );
}

function Scalar({ schema, value, onChange, issues, path = '', label, required }: Props) {
  const invalid = issues.some((i) => i.path === path);
  const common = `w-full ${invalid ? 'input-error select-error' : ''}`;
  let control: React.ReactNode;
  if (schema.enum) {
    control = (
      <select className={`select select-bordered select-sm ${common}`} value={value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
        <option value="">{required ? 'Choose' : 'Not set'}</option>
        {schema.enum.map((o) => (
          <option key={String(o)} value={String(o)}>
            {String(o)}
          </option>
        ))}
      </select>
    );
  } else if (schema.type === 'boolean') {
    control = (
      <select className={`select select-bordered select-sm ${common}`} value={value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}>
        <option value="">Not set</option>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  } else if (schema.type === 'integer' || schema.type === 'number') {
    control = (
      <input
        type="number"
        step={schema.type === 'integer' ? 1 : 'any'}
        className={`input input-bordered input-sm ${common}`}
        placeholder={schema.default !== undefined ? String(schema.default) : undefined}
        value={typeof value === 'number' ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
      />
    );
  } else {
    control = (
      <input
        type="text"
        className={`input input-bordered input-sm ${common}`}
        placeholder={schema.default !== undefined ? String(schema.default) : undefined}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      />
    );
  }
  return (
    <Field label={label ?? path} required={required} description={schema.description} issues={issues} path={path}>
      {control}
    </Field>
  );
}

// A map has keys the operator names, such as the test cases of a gear or the
// templates of one. A key is renamed when the field loses focus.
function MapEditor({ schema, value, onChange, issues, path = '', label = '' }: Props) {
  const entries = isObject(value) ? Object.entries(value) : [];
  const sub = (isObject(schema.additionalProperties) ? schema.additionalProperties : {}) as Schema;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const set = (next: Array<[string, unknown]>) => onChange(next.length === 0 ? undefined : Object.fromEntries(next));
  const rename = (from: string, to: string) => {
    const name = to.trim();
    setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== from)));
    if (name === '' || name === from || entries.some(([k]) => k === name)) return;
    set(entries.map(([k, v]) => [k === from ? name : k, v]));
  };
  return (
    <fieldset className="flex flex-col gap-2 rounded-box border border-base-300 p-3">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      {schema.description ? <p className="text-xs text-base-content/60">{schema.description}</p> : null}
      {entries.map(([k, v]) => (
        <div key={k} className="flex flex-col gap-2 rounded-box bg-base-200 p-2">
          <div className="flex items-center gap-2">
            <input
              aria-label={`Name of ${label} entry ${k}`}
              className="input input-bordered input-xs font-mono"
              value={drafts[k] ?? k}
              onChange={(e) => setDrafts((d) => ({ ...d, [k]: e.target.value }))}
              onBlur={(e) => rename(k, e.target.value)}
            />
            <button type="button" className="btn btn-ghost btn-xs ml-auto" onClick={() => set(entries.filter(([name]) => name !== k))}>
              Remove
            </button>
          </div>
          <Node schema={sub} value={v} onChange={(nv) => set(entries.map(([name, old]) => [name, name === k ? nv : old]))} issues={issues} path={join(path, k)} label={k} bare />
        </div>
      ))}
      <button
        type="button"
        className="btn btn-outline btn-xs self-start"
        onClick={() => {
          let n = entries.length + 1;
          while (entries.some(([k]) => k === `entry-${n}`)) n += 1;
          set([...entries, [`entry-${n}`, blank(sub)]]);
        }}
      >
        Add entry
      </button>
    </fieldset>
  );
}

function ListEditor({ schema, value, onChange, issues, path = '', label = '' }: Props) {
  const items = Array.isArray(value) ? value : [];
  const sub = schema.items ?? {};
  const set = (next: unknown[]) => onChange(next.length === 0 ? undefined : next);
  return (
    <fieldset className="flex flex-col gap-2 rounded-box border border-base-300 p-3">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      {schema.description ? <p className="text-xs text-base-content/60">{schema.description}</p> : null}
      {items.map((v, i) => (
        <div key={i} className="flex flex-col gap-2 rounded-box bg-base-200 p-2">
          <div className="flex items-center gap-2">
            <span className="text-xs text-base-content/60">#{i + 1}</span>
            <button type="button" className="btn btn-ghost btn-xs ml-auto" onClick={() => set(items.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
          <Node schema={sub} value={v} onChange={(nv) => set(items.map((old, j) => (j === i ? nv : old)))} issues={issues} path={join(path, i)} label={`${label} #${i + 1}`} bare />
        </div>
      ))}
      <button type="button" className="btn btn-outline btn-xs self-start" onClick={() => set([...items, blank(sub)])}>
        Add item
      </button>
    </fieldset>
  );
}

function ObjectEditor({ schema, value, onChange, issues, path = '', label = '', bare }: Props & { bare?: boolean }) {
  const obj = isObject(value) ? value : {};
  const props = schema.properties ?? {};
  const known = new Set(Object.keys(props));
  const others = Object.entries(obj).filter(([k]) => !known.has(k) && !isObject(schema.additionalProperties));
  const set = (key: string, v: unknown) => {
    const next = { ...obj };
    if (v === undefined) delete next[key];
    else next[key] = v;
    onChange(Object.keys(next).length === 0 && !bare ? undefined : next);
  };
  const body = (
    <div className="flex flex-col gap-3">
      {Object.entries(props).map(([key, sub]) => (
        <Node key={key} schema={sub} value={obj[key]} onChange={(v) => set(key, v)} issues={issues} path={join(path, key)} label={key} required={(schema.required ?? []).includes(key)} />
      ))}
      {isObject(schema.additionalProperties) && Object.keys(props).length === 0 ? (
        <MapEditor schema={schema} value={value} onChange={onChange} issues={issues} path={path} label={label} />
      ) : null}
      {others.length > 0 ? (
        <div className="rounded-box bg-base-200 p-2 text-xs">
          <p className="font-medium">Other fields, kept as they are</p>
          <ul className="mt-1 font-mono">
            {others.map(([k, v]) => (
              <li key={k} className="break-all">
                {k}: {JSON.stringify(v)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
  if (bare || path === '') return body;
  return (
    <details open className="rounded-box border border-base-300 p-3">
      <summary className="cursor-pointer select-none text-sm font-medium">{label}</summary>
      <div className="mt-2">{body}</div>
    </details>
  );
}

function Node(props: Props & { bare?: boolean }) {
  const { schema } = props;
  if (schema.type === 'object') {
    // A schema with only additionalProperties is a map; one with properties is a record.
    if (isObject(schema.additionalProperties) && !schema.properties) return <MapEditor {...props} />;
    return <ObjectEditor {...props} />;
  }
  if (schema.type === 'array') return <ListEditor {...props} />;
  return <Scalar {...props} />;
}

export function SchemaForm(props: Props) {
  return <Node {...props} />;
}

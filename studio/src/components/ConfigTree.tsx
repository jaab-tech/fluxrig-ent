import { useState } from 'react';

// A configuration, read only: nested keys open and close, empty values are left
// out unless asked for, and a value that looks like a credential is hidden.
// What a gear, a Rack or the Mixer keeps secret stays out of the page.

export const HIDDEN = '(hidden)';

// A key names a credential when it says secret, password, token and the like.
// A path to a key file is not one, and neither is a field called correlation_key.
const SECRET_KEY = /secret|passw(or)?d|token|credential|private[_-]?key|api[_-]?key|signing[_-]?key|bootstrap/i;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.every(isEmpty);
  if (typeof v === 'object') return Object.values(v as object).every(isEmpty);
  return false;
}

function Scalar({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') return <span className="text-base-content/40">(empty)</span>;
  return <span className="break-all">{String(value)}</span>;
}

function Node({ name, value, showEmpty }: { name: string; value: unknown; showEmpty: boolean }) {
  if (isSecretKey(name)) {
    return (
      <div className="flex gap-2">
        <span className="shrink-0 text-base-content/60">{name}</span>
        <span>{HIDDEN}</span>
      </div>
    );
  }
  if (!showEmpty && isEmpty(value)) return null;
  const isList = Array.isArray(value);
  if (value !== null && typeof value === 'object') {
    const entries: Array<[string, unknown]> = isList ? (value as unknown[]).map((v, i) => [String(i), v]) : Object.entries(value as object);
    const count = entries.length;
    // A list of plain values reads better on one line.
    if (isList && entries.every(([, v]) => v === null || typeof v !== 'object')) {
      return (
        <div className="flex gap-2">
          <span className="shrink-0 text-base-content/60">{name}</span>
          <span className="break-all">{entries.map(([, v]) => String(v)).join(', ')}</span>
        </div>
      );
    }
    return (
      <details open={count <= 6} className="group">
        <summary className="cursor-pointer select-none text-base-content/80">
          {name} <span className="text-base-content/40">{isList ? `[${count}]` : ''}</span>
        </summary>
        <div className="ml-3 border-l border-base-300 pl-3">
          {entries.map(([k, v]) => (
            <Node key={k} name={isList ? `#${Number(k) + 1}` : k} value={v} showEmpty={showEmpty} />
          ))}
        </div>
      </details>
    );
  }
  return (
    <div className="flex gap-2">
      <span className="shrink-0 text-base-content/60">{name}</span>
      <Scalar value={value} />
    </div>
  );
}

export function ConfigTree({ title, value }: { title: string; value: unknown }) {
  const [showEmpty, setShowEmpty] = useState(false);
  if (value === null || typeof value !== 'object' || (isEmpty(value) && !showEmpty)) {
    return (
      <section>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-1 text-xs text-base-content/60">Nothing is configured.</p>
      </section>
    );
  }
  return (
    <section>
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <label className="ml-auto flex cursor-pointer items-center gap-1 text-xs text-base-content/60">
          <input type="checkbox" className="checkbox checkbox-xs" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} />
          empty values
        </label>
      </div>
      <div className="mt-1 flex flex-col gap-0.5 font-mono text-xs">
        {Object.entries(value as object).map(([k, v]) => (
          <Node key={k} name={k} value={v} showEmpty={showEmpty} />
        ))}
      </div>
    </section>
  );
}

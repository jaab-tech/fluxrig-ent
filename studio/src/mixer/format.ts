// bytes writes a size for a person: bytes, KiB or MiB.
export function bytes(n: number | undefined): string {
  const v = n ?? 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KiB`;
  return `${(v / 1024 / 1024).toFixed(1)} MiB`;
}

// plural writes a count with its noun: 1 error, 2 errors.
export const plural = (n: number, noun: string, nouns = `${noun}s`) => `${n.toLocaleString()} ${n === 1 ? noun : nouns}`;

// The name of a kind of the store, for a count of it.
export function kindCount(kind: string | undefined, n: number): string {
  if (kind === 'wasm') return plural(n, 'Wasm module');
  return plural(n, `${kind ?? ''} version`);
}

// The windows an operator picks for the logs and the totals, as the Mixer reads
// them: a duration back from now.
export const WINDOWS = [
  { id: '15m', label: 'Last 15 minutes' },
  { id: '1h', label: 'Last hour' },
  { id: '6h', label: 'Last 6 hours' },
  { id: '24h', label: 'Last 24 hours' },
] as const;

export const windowLabel = (id: string) => WINDOWS.find((w) => w.id === id)?.label ?? id;

// The badge of a severity: errors red, warnings amber, the rest quiet.
export function severityBadge(severity: string | undefined): string {
  const s = (severity ?? '').toUpperCase();
  if (s === 'ERROR' || s === 'FATAL') return 'badge-error';
  if (s.startsWith('WARN')) return 'badge-warning';
  if (s === 'INFO') return 'badge-info badge-outline';
  return 'badge-ghost';
}

// The severities from the most to the least severe, for the order of the counts.
const ORDER = ['FATAL', 'ERROR', 'WARN', 'WARNING', 'INFO', 'DEBUG', 'TRACE'];

export function bySeverity(counts: Record<string, number> | undefined): Array<[string, number]> {
  const rank = (s: string) => {
    const i = ORDER.indexOf(s);
    return i < 0 ? ORDER.length : i;
  };
  return Object.entries(counts ?? {}).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

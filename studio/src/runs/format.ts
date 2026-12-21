import { dateTime } from '../components/time';

export const count = (n: number | undefined) => (n ?? 0).toLocaleString();

// andList joins names for a sentence: a, b and c.
export function andList(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export function ms(v: number | undefined): string {
  if (v === undefined || v === 0) return '-';
  return v < 10 ? `${v.toFixed(2)} ms` : v < 1000 ? `${v.toFixed(1)} ms` : `${(v / 1000).toFixed(2)} s`;
}

export const rate = (v: number | undefined) => `${(v ?? 0).toFixed(1)}/s`;

// The rate of a run going on is measured between two reports of a gear, so the
// first report has none yet. A zero beside messages already counted is not a
// rate of zero: it says so.
export const MEASURING = 'measuring the rate';
export const liveRate = (v: number, counted: number) => (v === 0 && counted > 0 ? MEASURING : rate(v));

// when is the date and the time of an instant, as Studio writes them all.
export const when = (iso?: string): string => dateTime(iso);

export function seconds(s: number): string {
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

// The id a run is given when the operator does not choose one: the test case and
// the moment, in the characters a run id may have.
export function runId(testCase: string, at: Date): string {
  const stamp = at.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `${testCase}-${stamp}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
}

export const VERDICT_LABEL: Record<string, string> = {
  pass: 'Passed',
  fail: 'Failed',
  inconclusive: 'Inconclusive',
  not_evaluated: 'Not evaluated',
};

export const VERDICT_BADGE: Record<string, string> = {
  pass: 'badge-success',
  fail: 'badge-error',
  inconclusive: 'badge-warning',
  not_evaluated: 'badge-ghost',
};

import { VERDICT_BADGE, VERDICT_LABEL } from './format';

// A run reads as passed only when a criterion passed it, and the word says so
// in words, not only by its colour.
export function Verdict({ verdict, open }: { verdict?: string; open?: boolean }) {
  if (open || !verdict) return <span className="badge badge-ghost badge-sm">{open ? 'Open' : 'No verdict'}</span>;
  return <span className={`badge badge-sm ${VERDICT_BADGE[verdict] ?? 'badge-ghost'}`}>{VERDICT_LABEL[verdict] ?? verdict}</span>;
}

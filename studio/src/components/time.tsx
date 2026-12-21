// Studio writes every date and time one way: 2026-12-19 09:38:32, 24-hour, in
// the browser's time zone. The zone is named under the pointer, not beside
// each date.

type Instant = string | number | Date | undefined;

const pad = (n: number) => String(n).padStart(2, '0');

function toDate(v: Instant): Date | undefined {
  if (v === undefined || v === '') return undefined;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

// dateTime is the date and the time: 2026-12-19 09:38:32. A text that is not
// a date is returned as it is, and nothing gives ''.
export function dateTime(v: Instant): string {
  const d = toDate(v);
  if (!d) return typeof v === 'string' ? v : '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(d)}`;
}

// timeOfDay is the time alone, 09:38:32, for a list of recent events.
export function timeOfDay(v: Instant): string {
  const d = toDate(v);
  if (!d) return typeof v === 'string' ? v : '';
  return clock(d);
}

// hourMinute is 09:38, for a time the reader needs only to the minute.
export function hourMinute(v: Instant): string {
  const d = toDate(v);
  if (!d) return typeof v === 'string' ? v : '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// zoneName names the browser's time zone and its offset at an instant:
// America/Montevideo, UTC-03:00.
export function zoneName(at = new Date()): string {
  const off = -at.getTimezoneOffset();
  const sign = off < 0 ? '-' : '+';
  const utc = `UTC${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  let zone: string;
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    zone = '';
  }
  return zone && zone !== 'UTC' ? `${zone}, ${utc}` : utc;
}

// zoneTitle is what a date says under the pointer.
export const zoneTitle = () => `Time in ${zoneName()}`;

// When writes an instant as dateTime, or as timeOfDay with time, in a <time>
// element that names the zone under the pointer.
export function When({ at, time, className }: { at: Instant; time?: boolean; className?: string }) {
  const d = toDate(at);
  const text = time ? timeOfDay(at) : dateTime(at);
  if (!d) return <span className={className}>{text}</span>;
  return (
    <time dateTime={d.toISOString()} title={zoneTitle()} className={className}>
      {text}
    </time>
  );
}

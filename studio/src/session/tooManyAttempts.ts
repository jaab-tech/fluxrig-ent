// tooManyAttempts says how long to wait after the Mixer refused a sign-in
// because there were too many attempts. retryAfter is the Retry-After header
// of the refusal, in seconds.
export function tooManyAttempts(retryAfter: string | null): string {
  const seconds = Math.ceil(Number(retryAfter));
  if (!retryAfter || !Number.isFinite(seconds) || seconds <= 0) {
    return 'Too many sign-in attempts. Try again later.';
  }
  if (seconds >= 120) return `Too many sign-in attempts. Try again in ${Math.ceil(seconds / 60)} minutes.`;
  return `Too many sign-in attempts. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
}

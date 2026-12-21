// Helpers of the lists of the store: the last import of a group of versions,
// and the text filter of a list.

// lastFiled is the newest import date of a group of versions, or '' when the
// store kept none.
export function lastFiled(versions: Array<{ imported_at?: string }>): string {
  let out = '';
  for (const v of versions) if (v.imported_at && v.imported_at > out) out = v.imported_at;
  return out;
}

// matches tells whether every word of the query is in one of the fields,
// whatever the case. An empty query matches everything.
export function matches(query: string, fields: Array<string | undefined>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = fields
    .filter((f): f is string => Boolean(f))
    .join(' ')
    .toLowerCase();
  return words.every((w) => text.includes(w));
}

// Pure helpers of the tables that sort and group their rows.

// The columns a table sorts by, and how two values compare: numbers as
// numbers, a missing number last, text in the order of the language.
export function compareBy<T>(key: keyof T, desc: boolean): (a: T, b: T) => number {
  return (a, b) => {
    const x = a[key];
    const y = b[key];
    if (typeof x === 'number' || typeof y === 'number') {
      if (x === undefined) return 1;
      if (y === undefined) return -1;
      return desc ? (y as number) - (x as number) : (x as number) - (y as number);
    }
    const r = String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true });
    return desc ? -r : r;
  };
}

// groupRows splits sorted rows by the value of key, the groups in the order
// of that value, an empty value last. A null key gives one group.
export function groupRows<T>(rows: T[], key: keyof T | null): Array<{ label: string; rows: T[] }> {
  if (key === null) return [{ label: '', rows }];
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = String(r[key] ?? '');
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, undefined, { numeric: true })))
    .map(([label, rs]) => ({ label, rows: rs }));
}

// A column of a DataTable: the key it sorts by, its heading, and its cell.
export type Column<T> = { key: keyof T & string; label: string; numeric?: boolean; cell: (r: T) => React.ReactNode };

// sorted orders rows by the column named sort, or by fallback.
export function sorted<T>(rows: T[], sort: string, desc: boolean, columns: Array<Column<T>>, fallback: keyof T): T[] {
  const key = (columns.find((c) => c.key === sort)?.key ?? fallback) as keyof T;
  return [...rows].sort(compareBy(key, desc));
}

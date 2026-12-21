// countOf says how many rows a list shows: "40 rows", or "3 of 40 rows" when
// a filter holds some back.
export function countOf(shown: number, total: number, noun: { one: string; many: string }): string {
  const name = total === 1 ? noun.one : noun.many;
  return shown === total ? `${total.toLocaleString('en')} ${name}` : `${shown.toLocaleString('en')} of ${total.toLocaleString('en')} ${name}`;
}

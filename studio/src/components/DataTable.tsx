import type { Column } from './table';

export type { Column } from './table';

// DataTable is a sortable table of rows, grouped by one column or not. A click on
// a row selects it; its first cell is a button for the keyboard.
export function DataTable<T>({
  label,
  columns,
  groups,
  rowKey,
  rowName,
  selected,
  sort,
  desc,
  onSort,
  onSelect,
}: {
  label: string;
  columns: Array<Column<T>>;
  groups: Array<{ label: string; rows: T[] }>;
  rowKey: (r: T) => string;
  rowName: (r: T) => string;
  selected: string;
  sort: string;
  desc: boolean;
  onSort: (key: string) => void;
  onSelect: (key: string) => void;
}) {
  const grouped = groups.length > 1 || groups[0]?.label !== '';
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="table table-sm">
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                aria-sort={sort === c.key ? (desc ? 'descending' : 'ascending') : 'none'}
                className={`whitespace-nowrap ${c.numeric ? 'text-right' : ''}`}
              >
                <button type="button" className="inline-flex items-center gap-1 hover:underline" onClick={() => onSort(c.key)}>
                  {c.label}
                  <span aria-hidden className="text-base-content/50">
                    {sort === c.key ? (desc ? '▼' : '▲') : ''}
                  </span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.label || '-'}>
            {grouped ? (
              <tr className="bg-base-200">
                <th colSpan={columns.length} scope="rowgroup" className="text-xs">
                  {g.label || 'None'} <span className="font-normal text-base-content/60">({g.rows.length})</span>
                </th>
              </tr>
            ) : null}
            {g.rows.map((r) => {
              const k = rowKey(r);
              const on = k === selected;
              return (
                <tr key={k} aria-selected={on} className={`cursor-pointer ${on ? 'bg-base-300' : 'hover:bg-base-200'}`} onClick={() => onSelect(k)}>
                  {columns.map((c, i) => (
                    <td key={c.key} className={`whitespace-nowrap ${c.numeric ? 'text-right tabular-nums' : ''}`}>
                      {i === 0 ? (
                        <button type="button" className="text-left font-medium hover:underline" aria-label={`Show ${rowName(r)}`} aria-pressed={on} onClick={(e) => (e.stopPropagation(), onSelect(k))}>
                          {c.cell(r)}
                        </button>
                      ) : (
                        c.cell(r)
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

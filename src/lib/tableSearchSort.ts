// The PURE in-table search + sort the DataTable applies to its `data` before
// rendering. Lives in its own module (not in the DataTable component file) so a
// non-component caller — e.g. the job-list PRINT path (#15) — can reproduce the
// EXACT rows and order the table is showing (the in-table search box + the
// clicked column sort), guaranteeing paper == screen. DataTable uses this same
// function internally; keep them in lock-step.

export type SortDir = 'asc' | 'desc';

// Full-width letters, digits and signs (pasted from some supplier documents) match their plain forms.
// One character maps to one character, so nothing that matched before stops matching.
const searchText = (value: unknown) => String(value)
  .replace(/[\uFF01-\uFF5E]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0))
  .replace(/\u3000/g, ' ')
  .toLowerCase();

export function applyTableSearchSort<T extends object>(
  data: T[],
  searchKeys: string[],
  search: string,
  sortKey: string | null,
  sortDir: SortDir
): T[] {
  const get = (row: T, key: string): unknown => (row as Record<string, unknown>)[key];
  let result = data;
  if (search && searchKeys.length > 0) {
    const lower = searchText(search);
    result = result.filter((row) =>
      searchKeys.some((key) => {
        const val = get(row, key);
        return val != null && searchText(val).includes(lower);
      })
    );
  }
  if (sortKey) {
    result = [...result].sort((a, b) => {
      const aVal = get(a, sortKey);
      const bVal = get(b, sortKey);
      if (aVal == null) return 1;
      if (bVal == null) return -1;
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        return sortDir === 'asc' ? aVal - bVal : bVal - aVal;
      }
      const cmp = String(aVal).localeCompare(String(bVal), undefined, sortKey === 'claim_number' ? { numeric: true } : undefined);
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }
  return result;
}

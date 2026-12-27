import { normalize } from './excel.service.js';
const MAX_PAGE_SIZE = 100;
function compare(a, b) { const na = Number(a), nb = Number(b); return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' }); }
export function resolveColumn(columns, requested) { const key = normalize(requested); return columns.find(c => normalize(c) === key) || columns.find(c => normalize(c).includes(key) || key.includes(normalize(c))) || null; }
export function filterRecords(store, { q = '', filters = [] } = {}) {
  const dataset = store.get();
  if (!dataset) return [];
  let candidates = null;
  const rawQ = String(q ?? '').trim();
  const isQuoted = /^["“].+["”]$/.test(rawQ);
  const term = normalize(isQuoted ? rawQ.slice(1, -1) : rawQ);
  if (term) {
    for (const column of dataset.columns) {
      const exact = store.index(column)?.get(term);
      if (exact) { candidates = candidates === null ? new Set(exact) : new Set([...candidates].filter(i => exact.includes(i))); }
    }
  }
  const base = candidates === null ? dataset.records.map((_, i) => i) : [...candidates];
  return base.map(i => dataset.records[i]).filter(record => {
    if (term && !dataset.columns.some(c => isQuoted ? normalize(record[c]) === term : normalize(record[c]).includes(term))) return false;
    return filters.every(f => {
      const col = resolveColumn(dataset.columns, f.column || '');
      if (!col) return false;
      const actual = record[col], expected = f.value;
      switch (f.operator || 'eq') {
        case 'eq': return normalize(actual) === normalize(expected);
        case 'contains': return normalize(actual).includes(normalize(expected));
        case 'gt': return compare(actual, expected) > 0;
        case 'gte': return compare(actual, expected) >= 0;
        case 'lt': return compare(actual, expected) < 0;
        case 'lte': return compare(actual, expected) <= 0;
        default: return false;
      }
    });
  });
}
export function paginate(records, page = 1, pageSize = 20) {
  page = Math.max(1, Number.parseInt(page, 10) || 1);
  pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.parseInt(pageSize, 10) || 20));
  return { records: records.slice((page - 1) * pageSize, page * pageSize), total: records.length, page, pageSize, totalPages: Math.ceil(records.length / pageSize) };
}

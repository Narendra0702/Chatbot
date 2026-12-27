import crypto from 'node:crypto';
import { normalize } from './excel.service.js';

const MAX_SETS = 30, TTL_MS = 60 * 60 * 1000;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const PAGE_SIZES = [25, 50, 100, 250, 500, 1000];
export const OPERATORS = ['contains', 'notContains', 'equals', 'notEquals', 'startsWith', 'endsWith', 'empty', 'notEmpty', 'gt', 'gte', 'lt', 'lte'];

export class ResultError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

/**
 * In-memory registry of complete results. A raw-row set stores only integer positions into dataset.records (no copies
 * of row data), so 10k+ matches cost a few dozen KB. An aggregate set stores the computed table plus, for every table
 * row, the positions of the raw records behind it (used for drill-down).
 */
export function createResultSets(store) {
  const sets = new Map();
  const prune = () => {
    const now = Date.now();
    for (const [id, set] of sets) if (now - set.touched > TTL_MS) sets.delete(id);
    if (sets.size > MAX_SETS) {                      // evict least recently used, so an open aggregate survives drill-downs
      const order = [...sets.values()].sort((x, y) => x.touched - y.touched);
      for (const victim of order.slice(0, sets.size - MAX_SETS)) sets.delete(victim.id);
    }
  };
  const newId = () => crypto.randomBytes(12).toString('base64url');
  const api = {
    create({ query = '', indexes, highlightTerms = [] }) {
      const dataset = store.get();
      if (!dataset) throw new ResultError(409, 'Upload a workbook before searching.');
      const unique = [...new Set(indexes)];            // a record can never appear twice
      const bySheet = new Map();
      for (const i of unique) {
        const key = dataset.sheetOf(i).key;
        if (!bySheet.has(key)) bySheet.set(key, []);
        bySheet.get(key).push(i);
      }
      const set = { id: newId(), kind: 'rows', query, highlightTerms, version: store.version(), total: unique.length, bySheet, touched: Date.now(), created: new Date().toISOString() };
      sets.set(set.id, set); prune();
      return set;
    },
    createAggregate({ query = '', title, subtitle = '', agg, loco = null, highlightTerms = [] }) {
      if (!store.get()) throw new ResultError(409, 'Upload a workbook before searching.');
      const set = { id: newId(), kind: 'aggregate', query, title, subtitle, mode: agg.mode, columns: agg.columns, rows: agg.rows, rowIndexes: agg.rowIndexes, rowLabels: agg.rowLabels, totalRecords: agg.totalRecords, totalGroups: agg.totalGroups, groupBy: agg.groupBy, loco, highlightTerms, drills: new Map(), version: store.version(), total: agg.rows.length, touched: Date.now(), created: new Date().toISOString() };
      sets.set(set.id, set); prune();
      return set;
    },
    get(id) {
      const set = sets.get(String(id));
      if (!set || set.version !== store.version() || !store.get()) throw new ResultError(410, 'These results are no longer available (the workbook changed or the session expired). Please run the search again.', 'RESULTS_EXPIRED');
      set.touched = Date.now();
      return set;
    },
    getAggregate(id) { const set = api.get(id); if (set.kind !== 'aggregate') throw new ResultError(400, 'This result set is not an aggregate.'); return set; },
    /** Raw rows behind one aggregate table row, as a normal result set (reused if already created). */
    drill(id, row) {
      const agg = api.getAggregate(id), rid = Number(row);
      if (!Number.isInteger(rid) || rid < 0 || rid >= agg.rows.length) throw new ResultError(400, 'Unknown aggregate row.');
      const existing = agg.drills.get(rid);
      if (existing && sets.has(existing)) { sets.get(existing).touched = Date.now(); return sets.get(existing); }
      const label = agg.rowLabels?.[rid] || String(agg.rows[rid][0]);
      const set = api.create({ query: `${agg.title} › ${label}`, indexes: agg.rowIndexes[rid], highlightTerms: [label] });
      agg.drills.set(rid, set.id); return set;
    }
  };
  return api;
}

// ---------- column filtering / sorting (shared by grid, Excel export and Google export) ----------
const isBlank = (v) => v === '' || v == null;
function parseNumber(v) { if (typeof v === 'number') return v; const s = String(v ?? '').trim().replace(/,/g, ''); return s !== '' && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : NaN; }
function compareValues(a, b) {
  const na = parseNumber(a), nb = parseNumber(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return collator.compare(String(a ?? ''), String(b ?? ''));
}
function matcher(filter) {
  const value = normalize(filter.value);
  switch (filter.op) {
    case 'contains': return (v) => normalize(v).includes(value);
    case 'notContains': return (v) => !normalize(v).includes(value);
    case 'equals': return (v) => normalize(v) === value;
    case 'notEquals': return (v) => normalize(v) !== value;
    case 'startsWith': return (v) => normalize(v).startsWith(value);
    case 'endsWith': return (v) => normalize(v).endsWith(value);
    case 'empty': return (v) => isBlank(v) || String(v).trim() === '';
    case 'notEmpty': return (v) => !(isBlank(v) || String(v).trim() === '');
    case 'gt': case 'gte': case 'lt': case 'lte': {
      const num = parseNumber(filter.value);
      return (v) => { if (isBlank(v)) return false; const c = Number.isFinite(num) && Number.isFinite(parseNumber(v)) ? parseNumber(v) - num : collator.compare(String(v), String(filter.value)); return filter.op === 'gt' ? c > 0 : filter.op === 'gte' ? c >= 0 : filter.op === 'lt' ? c < 0 : c <= 0; };
    }
    default: return () => true;
  }
}

export function parseGridParams(source = {}) {
  let filters = source.filters ?? [];
  if (typeof filters === 'string') { try { filters = filters ? JSON.parse(filters) : []; } catch { throw new ResultError(400, 'filters must be valid JSON.'); } }
  if (!Array.isArray(filters) || filters.length > 30) throw new ResultError(400, 'Provide up to 30 column filters.');
  filters = filters.map((f) => ({ c: Number(f?.c), op: String(f?.op || 'contains'), value: String(f?.value ?? '').slice(0, 500) }));
  for (const f of filters) if (!Number.isInteger(f.c) || f.c < 0 || !OPERATORS.includes(f.op)) throw new ResultError(400, 'Invalid column filter.');
  const rawSize = String(source.pageSize ?? '100').toLowerCase();
  const pageSize = rawSize === 'all' ? 'all' : Math.min(PAGE_SIZES.at(-1), Math.max(1, Number.parseInt(rawSize, 10) || 100));
  const sort = source.sort === undefined || source.sort === '' || source.sort === null || source.sort === 'row' ? null : Number(source.sort);
  if (sort !== null && (!Number.isInteger(sort) || sort < 0)) throw new ResultError(400, 'Invalid sort column.');
  return { sheet: source.sheet ? String(source.sheet) : null, page: Math.max(1, Number.parseInt(source.page, 10) || 1), pageSize, sort, dir: String(source.dir).toLowerCase() === 'desc' ? 'desc' : 'asc', q: String(source.q ?? '').slice(0, 300), filters };
}

/** A tab = a group of worksheets with identical headers (one sheet, or the same schema across several files). */
export function tabOf(dataset, key) {
  const tab = dataset.groups.find((g) => g.key === key) || dataset.groups.find((g) => g.sheets.some((s) => s.name === key));
  if (!tab) throw new ResultError(404, `Worksheet "${key}" was not found.`);
  return tab;
}
function valueAt(dataset, i, tab, c) {
  const sheet = dataset.sheetOf(i);
  return dataset.records[i][sheet.columns[c].key || sheet.columns[c].label] ?? '';
}
const idsOf = (set, tab) => { const out = []; for (const s of tab.sheets) { const list = set.bySheet.get(s.key); if (list) for (const i of list) out.push(i); } return out; };

/** Ordered record positions of one tab after in-results search, column filters and sorting. */
export function selectRows(set, dataset, params) {
  const tab = tabOf(dataset, params.sheet);
  let ids = idsOf(set, tab);
  const width = tab.columns.length;
  for (const f of params.filters) if (f.c >= width) throw new ResultError(400, 'Filter column is out of range.');
  const terms = normalize(params.q).split(' ').filter(Boolean);
  const tests = params.filters.map((f) => ({ c: f.c, test: matcher(f) }));
  if (terms.length || tests.length) {
    ids = ids.filter((i) => {
      for (const t of tests) if (!t.test(valueAt(dataset, i, tab, t.c))) return false;
      if (terms.length) { let hay = ''; for (let c = 0; c < width; c++) hay += `${normalize(valueAt(dataset, i, tab, c))}\u0001`; for (const term of terms) if (!hay.includes(term)) return false; }
      return true;
    });
  }
  if (params.sort !== null) {
    if (params.sort >= width) throw new ResultError(400, 'Sort column is out of range.');
    const c = params.sort, sign = params.dir === 'desc' ? -1 : 1;
    // blanks always last; Array#sort is stable so ties keep the original search order
    ids.sort((a, b) => { const va = valueAt(dataset, a, tab, c), vb = valueAt(dataset, b, tab, c), ba = isBlank(va), bb = isBlank(vb); if (ba || bb) return ba === bb ? 0 : ba ? 1 : -1; return sign * compareValues(va, vb); });
  }
  return { tab, sheet: tab, ids };
}

export function sheetSummaries(set, dataset) {
  return dataset.groups.map((g) => ({ g, count: idsOf(set, g).length })).filter((x) => x.count).map(({ g, count }) => ({
    key: g.key, name: g.name, count, columnCount: g.columns.length, headerRow: g.headerRow, multi: g.multi,
    files: [...new Set(g.sheets.filter((s) => set.bySheet.has(s.key)).map((s) => s.file))]
  }));
}

export function queryResultSet(set, dataset, params) {
  if (set.kind === 'aggregate') throw new ResultError(400, 'This is an aggregate table; page it through /api/aggregates/:id.');
  const summaries = sheetSummaries(set, dataset);
  if (!summaries.length) throw new ResultError(404, 'This result set is empty.');
  const hit = params.sheet && summaries.find((s) => s.key === params.sheet || s.name === params.sheet);
  const resolved = { ...params, sheet: (hit || summaries[0]).key };
  const { tab, ids } = selectRows(set, dataset, resolved);
  const filteredTotal = ids.length;
  const all = resolved.pageSize === 'all';
  const size = all ? Math.max(filteredTotal, 1) : resolved.pageSize;
  const totalPages = Math.max(1, Math.ceil(filteredTotal / size));
  const page = Math.min(resolved.page, totalPages);
  const start = all ? 0 : (page - 1) * size, slice = ids.slice(start, all ? undefined : start + size);
  const cols = tab.columns.map((_, c) => c);
  const rows = slice.map((i) => ({ id: i, r: dataset.records[i]._source.row, v: cols.map((c) => valueAt(dataset, i, tab, c)) }));
  const summary = summaries.find((s) => s.key === tab.key);
  return {
    id: set.id, query: set.query, highlightTerms: set.highlightTerms, total: set.total,
    sheets: summaries,
    sheet: { key: tab.key, name: tab.name, headerRow: tab.headerRow, matchCount: summary.count, multi: tab.multi, files: summary.files, columns: tab.columns.map(({ index, label, letter, blank, role, meta }) => ({ index, label, letter, blank, role: role || null, meta: !!meta })) },
    filteredTotal, page, pageSize: all ? 'all' : size, totalPages,
    from: filteredTotal ? start + 1 : 0, to: start + rows.length,
    rows
  };
}

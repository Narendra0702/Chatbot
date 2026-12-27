import XLSX from 'xlsx';
import { selectRows, sheetSummaries } from './results.service.js';
import { orderAggregate } from './aggregate.service.js';

/** Sheet-ready tables for a result set: [{ title, headers, rows: [[...]] }]. Shared by the Excel and Google exports. */
export function buildTables(set, dataset, scope, params) {
  if (set.kind === 'aggregate') {      // aggregated view: one table, optionally in the user's current sort order
    const order = orderAggregate(set, scope === 'view' ? params.sort : null, params.dir);
    return [{ title: set.title, headers: set.columns.map((c) => c.label), rows: order.map((rid) => set.rows[rid].map((v) => (v == null ? '' : v))), sourceRows: [] }];
  }
  const summaries = sheetSummaries(set, dataset);
  const keys = scope === 'view' ? [summaries.find((s) => s.key === params.sheet || s.name === params.sheet)?.key || summaries[0].key] : summaries.map((s) => s.key);
  return keys.map((key) => {
    const all = { ...params, sheet: key };
    if (scope !== 'view') Object.assign(all, { q: '', filters: [], sort: null });
    const { tab, ids } = selectRows(set, dataset, all);
    const width = tab.columns.length;
    const sheetName = summaries.find((s) => s.key === key).name;
    const value = (i, c) => { const sh = dataset.sheetOf(i); return dataset.records[i][sh.columns[c].key || sh.columns[c].label] ?? ''; };
    return { title: sheetName, headers: tab.columns.map((c) => c.label), rows: ids.map((i) => Array.from({ length: width }, (_, c) => value(i, c))), sourceRows: ids.map((i) => dataset.records[i]._source.row) };
  });
}
const safeSheetName = (name, used) => {
  let base = String(name).replace(/[\\/?*[\]:]/g, '-').slice(0, 31) || 'Sheet', candidate = base, n = 2;
  while (used.has(candidate.toLowerCase())) { const suffix = ` (${n++})`; candidate = base.slice(0, 31 - suffix.length) + suffix; }
  used.add(candidate.toLowerCase()); return candidate;
};
export function buildXlsx(set, dataset, scope, params) {
  const tables = buildTables(set, dataset, scope, params);
  const wb = XLSX.utils.book_new(), used = new Set();
  let rows = 0;
  for (const t of tables) {
    const aoa = [t.headers, ...t.rows.map((r) => r.map((v) => (v === '' || v == null ? '' : String(v))))];
    const ws = XLSX.utils.aoa_to_sheet(aoa);   // strings stay text, so IDs such as 00123 keep their leading zeros
    ws['!cols'] = t.headers.map((h, c) => ({ wch: Math.min(60, Math.max(10, String(h).length + 2, ...t.rows.slice(0, 200).map((r) => String(r[c] ?? '').length))) }));
    ws['!freeze'] = { xSplit: 0, ySplit: 1 };
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(t.title, used));
    rows += t.rows.length;
  }
  return { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), rows };
}
export function exportFilename(set, ext) {
  const slug = String(set.query || 'results').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'results';
  return `DataPilot-${slug}-${new Date().toISOString().slice(0, 10)}.${ext}`;
}

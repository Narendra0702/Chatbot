import { test } from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseWorkbook, detectHeaderRow } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { createResultSets, queryResultSet, parseGridParams, selectRows } from '../services/results.service.js';
import { buildXlsx } from '../services/export.service.js';
import { answerQuestion } from '../services/rag.service.js';
import { buildFixture } from './fixture.js';

const big = parseWorkbook(buildFixture(), 'fault.xlsx');

test('detects the real header row below banner rows and keeps exact names/order', () => {
  const s = big.sheets.find(x => x.name === 'SHEET');
  assert.deepEqual(s.columns.map(c => c.label), ['Date','Report Type','Loco No.','Zone','Shed','Loco Class','Fault Code','Fault Description','Location']);
  assert.equal(s.headerRow, 3);
  assert.equal(big.records[0]._source.row, 4);           // first data row is worksheet row 4
});
test('row numbers stay exact across blank rows', () => {
  const rec = big.records.filter(r => r._source.worksheet === 'SHEET');
  assert.equal(rec[3000]._source.row, 3000 + 4); assert.equal(rec[3001]._source.row, 3001 + 5);
});
test('blank and duplicate headers are labelled without shifting columns; sheets are independent', () => {
  const r = big.sheets.find(x => x.name === 'Roster');
  assert.deepEqual(r.columns.map(c => c.label), ['Loco', '', 'Status', 'Status', 'Owner']);
  assert.equal(r.columns[1].blank, true);
  const row = big.records.find(x => x._source.worksheet === 'Roster');
  assert.equal(row[r.columns[2].key], 'Active'); assert.equal(row[r.columns[3].key], 'Ok'); assert.equal(row[r.columns[1].key], 'x');
});
test('numeric first row is data, not a header', () => {
  assert.equal(detectHeaderRow([['1','2','3'],['4','5','6']]), -1);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[1,2],[3,4]]), 'N');
  const p = parseWorkbook(XLSX.write(wb,{type:'buffer',bookType:'xlsx'}), 'n.xlsx');
  assert.equal(p.records.length, 2); assert.deepEqual(p.sheets[0].columns.map(c => c.label), ['Column A','Column B']);
});

function setup() { const store = createDatasetStore(); store.replace(big); return { store, sets: createResultSets(store) }; }

test('chat returns resultSetId whose set holds every match (827), and pages cover all rows with no duplicates', async () => {
  const { store, sets } = setup();
  const answer = await answerQuestion(store, 'find loco no 17540', [], sets);
  const set = sets.get(answer.resultSetId);
  assert.equal(answer.total, set.total);
  for (const size of ['25', '50', '100', '250', '1000', 'all']) {
    const first = queryResultSet(set, store.get(), parseGridParams({ pageSize: size, page: 1, sheet: 'SHEET' }));
    const seen = new Set(); let pages = first.totalPages;
    for (let p = 1; p <= pages; p++) { const r = queryResultSet(set, store.get(), parseGridParams({ pageSize: size, page: p, sheet: 'SHEET' })); for (const row of r.rows) { assert.ok(!seen.has(row.id)); seen.add(row.id); } }
    assert.equal(seen.size, first.filteredTotal);
    assert.equal(first.sheets.reduce((n, s) => n + s.count, 0), set.total);
  }
});
test('sort is correct/stable and filters/search are exact', async () => {
  const { store, sets } = setup();
  const set = sets.create({ query: 'all', indexes: store.get().records.map((_, i) => i) });
  const ds = store.get();
  const q = (o) => queryResultSet(set, ds, parseGridParams({ sheet: 'SHEET', pageSize: 'all', ...o }));
  const asc = q({ sort: 2, dir: 'asc' }).rows.map(r => Number(r.v[2]));
  assert.deepEqual(asc, [...asc].sort((a, b) => a - b));
  const desc = q({ sort: 2, dir: 'desc' }).rows.map(r => Number(r.v[2]));
  assert.deepEqual(desc, [...asc].reverse());
  const expected = ds.records.filter(r => r._source.worksheet === 'SHEET' && r['Zone'] === 'NFR' && String(r['Fault Code']).startsWith('F10')).length;
  assert.equal(q({ filters: JSON.stringify([{ c: 3, op: 'equals', value: 'nfr' }, { c: 6, op: 'startsWith', value: 'F10' }]) }).filteredTotal, expected);
  assert.equal(q({ q: 'shed-3 wap-7' }).filteredTotal, ds.records.filter(r => r._source.worksheet === 'SHEET' && /shed-3/i.test(r['Shed']) && /wap-7/i.test(r['Loco Class'])).length);
});
test('results expire when the dataset changes', () => {
  const { store, sets } = setup(); const set = sets.create({ query: 'x', indexes: [0, 1] });
  store.replace(big); assert.throws(() => sets.get(set.id), /no longer available/);
});
test('duplicate indexes never produce duplicate rows', () => {
  const { store, sets } = setup(); const set = sets.create({ query: 'x', indexes: [5, 5, 6] }); assert.equal(set.total, 2);
});
test('Excel export contains every row with exact headers', () => {
  const { store, sets } = setup(); const set = sets.create({ query: 'x', indexes: store.get().records.map((_, i) => i) });
  const { buffer, rows } = buildXlsx(set, store.get(), 'all', parseGridParams({}));
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets['SHEET'], { header: 1, defval: '' });
  assert.equal(aoa.length - 1, 12000); assert.equal(aoa[0][2], 'Loco No.'); assert.equal(rows, 12000 + 2);
});

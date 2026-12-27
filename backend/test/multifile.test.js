import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseWorkbook } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { createResultSets, queryResultSet, parseGridParams, ResultError } from '../services/results.service.js';
import { answerQuestion, NOT_FOUND } from '../services/rag.service.js';
import { buildXlsx } from '../services/export.service.js';
import { pageAggregate } from '../services/aggregate.service.js';

const H = ['Loco No.', 'Loco Class', 'Fault Code', 'Fault Description', 'Location', 'Zone', 'Shed'];
const book = (sheets) => { const wb = XLSX.utils.book_new(); for (const [name, aoa, merges] of sheets) { const ws = XLSX.utils.aoa_to_sheet(aoa); if (merges) ws['!merges'] = merges; XLSX.utils.book_append_sheet(wb, ws, name); } return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
const csv = (aoa) => Buffer.from(aoa.map((r) => r.join(',')).join('\n'));

// ---- deterministic source data (expected values are computed from these arrays, not from the engine)
const A = [
  ['12345', 'WAP-7', 'F101', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'],
  ['12345', 'WAP-7', 'F101', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'],
  ['12345', 'WAP-7', 'F101', 'Emergency braking', 'Chennai Central', 'SR', 'ED'],
  ['12345', 'WAP-7', 'F202', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB'],
  ['12345', 'WAP-7', 'F202', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB'],
  ['12345', 'WAP-7', 'F303', 'Traction motor overheating', 'Kanpur Central', 'NCR', 'GZB'],
  ['22222', 'WAG-9', 'F202', 'Pantograph fault', 'Chennai Central', 'SR', 'ED'],
  ['22222', 'WAG-9', 'F202', 'Pantograph fault', 'Chennai Central', 'SR', 'ED'],
  ['22222', 'WAG-9', 'F202', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB'],
  ['22222', 'WAG-9', 'F303', 'Traction motor overheating', 'Kanpur Central', 'NCR', 'GZB']
];
const B = [
  ['33333', 'WAP-5', 'F101', 'Emergency brake application', 'Kanpur Anwarganj', 'NCR', 'CNB'],
  ['33333', 'WAP-5', 'F404', 'Auxiliary converter trip', 'Chennai Central', 'SR', 'ED'],
  ['12345', 'WAG-9', 'F404', 'Auxiliary converter trip', 'Kanpur Central', 'NCR', 'GZB']   // same number, different class: a different locomotive
];
const bufA = () => book([['Faults', [['NCR FAULT REPORT – JANUARY'], [], H, ...A]]]);                          // banner + blank row above the header
const bufB = () => book([['Jan', [H.map((h, i) => (i === 2 || i === 5 ? '' : h)), ...B]]]);                      // header with two blank cells (sparse)
const bufC = () => csv([['Loco', 'Owner', 'Status'], ['12345', 'NR', 'Active'], ['22222', 'WR', 'Idle']]);

function load(files) { const store = createDatasetStore(), sets = createResultSets(store); for (const [buf, name] of files) store.add(parseWorkbook(buf, name)); return { store, sets, ds: () => store.get() }; }
const ask = (env, q, extra = {}) => answerQuestion(env.store, q, [], env.sets, extra);
const countWhere = (rows, fn) => rows.filter(fn).length;

test('header row is found below banner/blank rows and exact header text is kept in order', () => {
  const p = parseWorkbook(bufA(), 'a.xlsx');
  assert.equal(p.sheets[0].headerRow, 3);
  assert.deepEqual(p.sheets[0].columns.map((c) => c.label), H);
  assert.equal(p.records.length, A.length);
  assert.equal(p.records[2]['Location'], 'Chennai Central');
  assert.equal(p.records[2]._source.row, 6);
});

test('sparse header (blank cells) keeps the real header row and never shifts data columns', () => {
  const p = parseWorkbook(bufB(), 'b.xlsx');
  assert.equal(p.sheets[0].headerRow, 1);
  const labels = p.sheets[0].columns.map((c) => c.label);
  assert.equal(labels[0], 'Loco No.'); assert.equal(labels[3], 'Fault Description'); assert.equal(labels[6], 'Shed');
  assert.equal(p.sheets[0].columns[2].blank, true);
  assert.equal(p.records[0][p.sheets[0].columns[3].key], 'Emergency brake application');
  assert.equal(p.records[0]['Loco Class'], 'WAP-5');
});

test('merged header cell preserves only the actual top-left header and keeps covered column data aligned', () => {
  const buf = book([['S', [['Loco No.', 'Location', '', 'Shed'], ['1', 'X', 'Y', 'Z'], ['2', 'X', 'Y', 'Z']], [{ s: { r: 0, c: 1 }, e: { r: 0, c: 2 } }]]]);
  const p = parseWorkbook(buf, 'm.xlsx');
  assert.deepEqual(p.sheets[0].columns.map((c) => c.label), ['Loco No.', 'Location', '', 'Shed']);
  assert.equal(p.records[0][p.sheets[0].columns[2].key], 'Y');
});

test('headers preserve exact whitespace, punctuation, duplicate names and blank merged positions', () => {
  const headers = ['  Loco Class  ', 'Fault: Code!', 'Fault: Code!', ''];
  const p = parseWorkbook(book([['Exact', [['Report title'], headers, ['WAP-7', 'F1', 'F2', 'tail']]]]), 'exact.xlsx');
  assert.deepEqual(p.sheets[0].columns.map((c) => c.label), headers);
  assert.deepEqual(p.sheets[0].columns.map((c) => c.key), ['__datapilot_col_0', '__datapilot_col_1', '__datapilot_col_2', '__datapilot_col_3']);
  assert.deepEqual(p.sheets[0].columns.map((c) => p.records[0][c.key]), ['WAP-7', 'F1', 'F2', 'tail']);
  const repeated = parseWorkbook(book([['Repeated', [['Same', 'Same', 'Same'], ['a', 'b', 'c']]]]), 'repeated.xlsx');
  assert.deepEqual(repeated.sheets[0].columns.map((c) => c.label), ['Same', 'Same', 'Same']);
  const env = load([[book([['Exact', [headers, ['WAP-7', 'F1', 'F2', 'tail']]]]), 'exact.xlsx']]);
  const set = env.sets.create({ query: 'exact headers', indexes: [0] });
  const grid = queryResultSet(set, env.ds(), parseGridParams({ pageSize: 'all' }));
  assert.deepEqual(grid.sheet.columns.map((c) => c.label), headers);
  const exported = buildXlsx(set, env.ds(), 'all', parseGridParams({ pageSize: 'all' }));
  const wb = XLSX.read(exported.buffer);
  const exportedHeaders = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })[0];
  assert.deepEqual(exportedHeaders, headers);
});

test('bundled sample workbooks retain their literal header rows and detect locomotive class', () => {
  const dir = fileURLToPath(new URL('../samples/', import.meta.url));
  const expected = ['Loco No.', 'Loco Class', 'Fault Code', 'Fault Description', 'Location', 'Zone', 'Shed'];
  const env = load([
    [fs.readFileSync(path.join(dir, 'NCR_Faults.xlsx')), 'NCR_Faults.xlsx'],
    [fs.readFileSync(path.join(dir, 'SR_Faults.xlsx')), 'SR_Faults.xlsx'],
    [fs.readFileSync(path.join(dir, 'WCR_Defects.csv')), 'WCR_Defects.csv']
  ]);
  for (const [filename, sheetName] of [['NCR_Faults.xlsx', 'Faults'], ['NCR_Faults.xlsx', 'Archive'], ['SR_Faults.xlsx', 'Faults']]) {
    const sheet = env.ds().sheets.find((s) => s.file === filename && s.name === sheetName);
    assert.ok(sheet, `${filename}/${sheetName} exists`);
    assert.deepEqual(sheet.columns.map((c) => c.label), expected);
    assert.equal(sheet.roles.class, 1);
  }
  const csvSheet = env.ds().sheets.find((s) => s.file === 'WCR_Defects.csv');
  assert.deepEqual(csvSheet.columns.map((c) => c.label), ['Engine Number', 'Class', 'Fault Code', 'Defect', 'Station', 'Zone', 'Depot']);
  assert.equal(csvSheet.roles.class, 1);
});

test('files append, schemas unify, files can be removed; result sets survive appends but not removals', () => {
  const env = load([[bufA(), 'NCR.xlsx'], [csv([H, ...A.slice(0, 2)]), 'Copy.csv']]);
  const first = env.sets.create({ query: 'x', indexes: [0, 1, 2] });
  env.store.add(parseWorkbook(bufC(), 'Roster.csv'));
  assert.doesNotThrow(() => env.sets.get(first.id));                 // append keeps existing positions valid
  const st = env.store.status();
  assert.equal(st.fileCount, 3); assert.equal(st.recordCount, A.length + 2 + 2);
  assert.deepEqual(st.files[0].sheets[0].columns.map((c) => c.label), H);   // per-file, per-sheet registry
  assert.equal(env.ds().groups.length, 2);                                  // NCR+Copy share a schema, Roster differs
  const tab = env.ds().groups.find((g) => g.multi);
  assert.deepEqual(tab.columns.map((c) => c.label), H); // multi-file provenance is metadata, never synthetic grid/export headers
  env.store.add(parseWorkbook(bufA(), 'NCR.xlsx'.replace('.xlsx', '2.xlsx')));      // same content, different name is still tracked by hash in the controller
  const id = env.store.status().files[1].id;
  assert.equal(env.store.remove(id), true);
  assert.equal(env.store.status().fileCount, 3);
  assert.throws(() => env.sets.get(first.id), ResultError);                 // removal shifts positions -> expired
  assert.equal(env.store.remove('nope'), false);
});

test('"Kanpur Central" matches only Kanpur Central, never Chennai Central', async () => {
  const env = load([[bufA(), 'NCR.xlsx'], [bufB(), 'SR.xlsx']]);
  const all = [...A, ...B], expected = countWhere(all, (r) => r[4] === 'Kanpur Central');
  const a = await ask(env, 'Kanpur Central');
  assert.equal(a.total, expected);
  const grid = queryResultSet(env.sets.get(a.resultSetId), env.ds(), parseGridParams({ pageSize: 'all' }));
  assert.ok(grid.rows.length && grid.rows.every((r) => r.v[grid.sheet.columns.findIndex((c) => c.label === 'Location')] === 'Kanpur Central'));
  assert.equal(grid.sheets.reduce((n, s) => n + s.count, 0), expected);   // results span two tabs because the two files have different header sets
  assert.deepEqual(a.interpreted.filters.map((f) => [f.label, f.value]), [['Location', 'Kanpur Central']]);
  const phrase = await ask(env, 'show me records in kanpur central please');
  assert.equal(phrase.total, expected);
  assert.equal((await ask(env, 'Kanpur')).total, countWhere(all, (r) => /kanpur/i.test(r[4])));  // partial word still finds both Kanpur stations
});

test('field-aware filters: class, loco number and location combine with AND', async () => {
  const env = load([[bufA(), 'NCR.xlsx'], [bufB(), 'SR.xlsx']]);
  const all = [...A, ...B];
  assert.equal((await ask(env, 'WAP-7')).total, countWhere(all, (r) => r[1] === 'WAP-7'));
  assert.equal((await ask(env, 'wap7 faults')).total, countWhere(all, (r) => r[1] === 'WAP-7'));
  assert.equal((await ask(env, 'locomotive 12345')).total, countWhere(all, (r) => r[0] === '12345'));
  assert.equal((await ask(env, 'WAP-7 loco no 12345 at Kanpur Central')).total, countWhere(all, (r) => r[1] === 'WAP-7' && r[0] === '12345' && r[4] === 'Kanpur Central'));
  assert.equal((await ask(env, 'WAP-7 or WAG-9')).total, countWhere(all, (r) => r[1] === 'WAP-7' || r[1] === 'WAG-9'));
});

test('intent search strips filler and maps "emergency braking" to its fault wordings', async () => {
  const env = load([[bufA(), 'NCR.xlsx'], [bufB(), 'SR.xlsx']]);
  const all = [...A, ...B], expected = countWhere(all, (r) => /emergency brak/i.test(r[3]));
  const a = await ask(env, 'give me locomotives who face emergency braking issue');
  assert.equal(a.total, expected);
  assert.ok(a.interpreted.ignored.includes('give') && a.interpreted.ignored.includes('issue'));
  assert.match(a.answer, /locomotives/);
  assert.equal(a.aggregate.mode, 'fleet');
  const aggPage = pageAggregate(env.sets.getAggregate(a.aggregate.id), {});
  const drill = env.sets.drill(a.aggregate.id, aggPage.rows[0].rid);
  const rows = queryResultSet(drill, env.ds(), parseGridParams({ pageSize: 'all' })).rows;
  assert.ok(rows.every((r) => /emergency brak/i.test(r.v[3])));
  assert.equal((await ask(env, 'emergency braking issue at kanpur central')).total, countWhere(all, (r) => /emergency brak/i.test(r[3]) && r[4] === 'Kanpur Central'));
  const none = await ask(env, 'emergency braking at Delhi Junction');
  assert.equal(none.answer, NOT_FOUND); assert.match(none.detail, /"delhi" does not appear/);
  assert.match(none.detail, new RegExp(`"emergency braking" matches ${expected} records`));   // per-condition counts are real, not zero
});

test('single-loco fault frequency: exact counts, shares, descending, drill-down returns the raw rows', async () => {
  const env = load([[bufA(), 'NCR.xlsx'], [bufB(), 'SR.xlsx']]);
  const a = await ask(env, 'Show fault frequency of locomotive WAP-7 loco no 12345');
  assert.equal(a.intent, 'aggregate'); assert.equal(a.aggregate.mode, 'single_loco');
  const page = pageAggregate(env.sets.getAggregate(a.aggregate.id), { pageSize: 50 });
  const mine = A.filter((r) => r[0] === '12345' && r[1] === 'WAP-7');
  assert.equal(a.aggregate.totalRecords, mine.length);
  const byDesc = {}; for (const r of mine) byDesc[r[3]] = (byDesc[r[3]] || 0) + 1;          // descriptions repeat -> grouped by description
  const expected = Object.entries(byDesc).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  const got = page.rows.map((r) => [r.v[0], r.v.at(-2), r.v.at(-1)]);
  assert.deepEqual(got.map((g) => [g[0], g[1]]), expected);
  assert.equal(got[0][2], Math.round((expected[0][1] / mine.length) * 1000) / 10);
  assert.equal(page.rows.reduce((n, r) => n + r.v.at(-2), 0), mine.length);
  assert.deepEqual(a.aggregate.columns.map((c) => c.label), ['Fault Description', 'Fault Code', 'Occurrences', 'Share %']);
  const drill = env.sets.drill(a.aggregate.id, page.rows[0].rid);
  const raw = queryResultSet(drill, env.ds(), parseGridParams({ pageSize: 'all' }));
  assert.equal(raw.filteredTotal, 2); assert.ok(raw.rows.every((r) => r.v[3] === 'Emergency brake application' && r.v[0] === '12345' && r.v[1] === 'WAP-7'));
  assert.equal(env.sets.drill(a.aggregate.id, page.rows[0].rid).id, drill.id);   // memoised
  assert.equal(a.context.loco.value, '12345');
});

test('faults are grouped by code when descriptions are free text (almost never repeat)', async () => {
  const rows = Array.from({ length: 40 }, (_, i) => [String(500 + (i % 2)), 'WAP-7', i % 6 === 0 ? 'F1' : 'F2', `Fault event number ${i} detail`, 'X', 'Z', 'S']);
  const env = load([[book([['S', [H, ...rows]]]), 'free.xlsx']]);
  const a = await ask(env, 'fault frequency of loco 500');
  assert.deepEqual(a.aggregate.columns.map((c) => c.label), ['Fault Code', 'Fault Description', 'Occurrences', 'Share %']);
  const page = pageAggregate(env.sets.getAggregate(a.aggregate.id), {});
  assert.deepEqual(page.rows.map((r) => [r.v[0], r.v.at(-2)]), [['F2', rows.filter((r) => r[0] === '500' && r[2] === 'F2').length], ['F1', rows.filter((r) => r[0] === '500' && r[2] === 'F1').length]].sort((x, y) => y[1] - x[1]));
});

test('"this locomotive" uses the previous answer; without context it asks which locomotive', async () => {
  const env = load([[bufA(), 'NCR.xlsx']]);
  const first = await ask(env, 'WAP-7 loco 12345');
  assert.equal(first.context.loco.value, '12345');
  const follow = await ask(env, 'What is the fault frequency in this locomotive?', { context: first.context });
  assert.equal(follow.aggregate.mode, 'single_loco'); assert.equal(follow.aggregate.totalRecords, 6);
  const lost = await ask(env, 'What is the fault frequency in this locomotive?');
  assert.match(lost.answer, /Which locomotive/);
});

test('fleet aggregation: per locomotive, descending, same loco number with different class stays separate', async () => {
  const env = load([[bufA(), 'NCR.xlsx'], [bufB(), 'SR.xlsx']]);
  const a = await ask(env, 'Show total faults per loco');
  assert.equal(a.aggregate.mode, 'fleet');
  const page = pageAggregate(env.sets.getAggregate(a.aggregate.id), { pageSize: 50 });
  const cols = a.aggregate.columns.map((c) => c.label);
  assert.deepEqual(cols.slice(0, 2), ['Loco No.', 'Loco Class']); assert.ok(cols.includes('Total Faults') && cols.includes('Top Recurring Fault') && cols.includes('Shed') && cols.includes('Zone'));
  const t = cols.indexOf('Total Faults');
  const counts = page.rows.map((r) => r.v[t]);
  assert.deepEqual(counts, [...counts].sort((x, y) => y - x));
  const all = [...A, ...B], exp = {}; for (const r of all) exp[`${r[0]}|${r[1]}`] = (exp[`${r[0]}|${r[1]}`] || 0) + 1;
  assert.equal(page.total, Object.keys(exp).length);
  for (const r of page.rows) assert.equal(r.v[t], exp[`${r.v[0]}|${r.v[1]}`]);
  assert.equal(page.rows[0].v[0], '12345'); assert.equal(page.rows[0].v[cols.indexOf('Top Recurring Fault')], 'Emergency brake application');
  const asc = await ask(env, 'aggregate faults by locomotive ascending');
  assert.equal(pageAggregate(env.sets.getAggregate(asc.aggregate.id), {}).rows[0].v[t], Math.min(...counts));
  const classOnly = await ask(env, 'total faults per loco for WAG-9');
  assert.equal(classOnly.aggregate.totalRecords, countWhere(all, (r) => r[1] === 'WAG-9'));
  const top1 = await ask(env, 'top 1 locos by faults');
  assert.equal(top1.aggregate.totalGroups, Object.keys(exp).length); assert.equal(env.sets.getAggregate(top1.aggregate.id).rows.length, 1);
});

test('fault-wise frequency across the fleet and aggregate export to xlsx', async () => {
  const env = load([[bufA(), 'NCR.xlsx'], [bufB(), 'SR.xlsx']]);
  const a = await ask(env, 'show fault frequency for WAP-7');
  assert.equal(a.aggregate.mode, 'faults'); assert.equal(a.aggregate.totalRecords, countWhere([...A, ...B], (r) => r[1] === 'WAP-7'));
  const { buffer, rows } = buildXlsx(env.sets.get(a.aggregate.id), env.ds(), 'all', parseGridParams({ pageSize: 'all' }));
  const wb = XLSX.read(buffer), aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  assert.equal(rows, a.aggregate.totalGroups); assert.equal(aoa.length, rows + 1); assert.equal(aoa[0].at(-2), 'Occurrences');
});

test('scope limits a search to chosen files; unified tab carries file/worksheet/row; roles tag the class column', async () => {
  const env = load([[bufA(), 'NCR.xlsx'], [bufB(), 'SR.xlsx']]);
  const files = env.store.status().files;
  const only = await ask(env, 'Kanpur Central', { scope: { fileIds: [files[1].id] } });
  assert.equal(only.total, countWhere(B, (r) => r[4] === 'Kanpur Central'));
  const all = await ask(env, 'Kanpur Central');
  const grid = queryResultSet(env.sets.get(all.resultSetId), env.ds(), parseGridParams({ pageSize: 'all' }));
  const labels = grid.sheet.columns.map((c) => c.label);
  assert.deepEqual(labels.slice(0, 7), H);                                   // SR file header was sparse; schema still unified by exact labels? see below
  assert.equal(grid.sheet.columns.find((c) => c.label === 'Loco Class').role, 'class');
});

test('performance: 3 workbooks / 15,000 rows index, search and aggregate quickly', async () => {
  const classes = ['WAP-7', 'WAG-9', 'WAP-5'], faults = ['Emergency brake application', 'Pantograph fault', 'Traction motor overheating', 'Auxiliary converter trip', 'Wheel slip'], places = ['Kanpur Central', 'Chennai Central', 'Nagpur Jn', 'Howrah Jn'];
  const mk = (seed) => Array.from({ length: 5000 }, (_, i) => { const n = 10000 + ((i * 7 + seed) % 900); return [String(n), classes[n % 3], `F${100 + ((i + seed) % 5)}`, faults[(i + seed) % 5], places[(i * 3 + seed) % 4], 'Z', 'S']; });
  const rows = [mk(1), mk(2), mk(3)];
  const env = load(rows.map((r, i) => [book([['Data', [H, ...r]]]), `big${i}.xlsx`]));
  assert.equal(env.store.status().recordCount, 15000);
  const flat = rows.flat();
  let t = Date.now();
  const k = await ask(env, 'Kanpur Central'); assert.equal(k.total, countWhere(flat, (r) => r[4] === 'Kanpur Central'));
  const e = await ask(env, 'emergency braking'); assert.equal(e.total, countWhere(flat, (r) => /emergency brak/i.test(r[3])));
  const f = await ask(env, 'total faults per loco'); assert.equal(f.aggregate.totalRecords, 15000);
  const s = await ask(env, 'fault frequency of loco 10001'); assert.equal(s.aggregate.totalRecords, countWhere(flat, (r) => r[0] === '10001'));
  assert.ok(Date.now() - t < 5000, `queries took ${Date.now() - t} ms`);
  const grid = queryResultSet(env.sets.get(k.resultSetId), env.ds(), parseGridParams({ pageSize: 100, page: 2 }));
  assert.equal(grid.from, 101); assert.equal(grid.to, 200); assert.equal(grid.filteredTotal, k.total); assert.equal(grid.sheet.multi, true);
});
